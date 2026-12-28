import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  followUp,
  followUpChoice,
  followUpMail,
  heldMail,
  type mailbox,
  outgoing,
} from "../db/schema";
import { gmailFor } from "../gmail/connect";
import { pullChanges } from "../gmail/sync";
import { getPreferences } from "../mail/preferences";
import { hoursFor, review, stepSent } from "./followups/runs";
import { startAfterSending } from "./followups/start";
import { holdUntil, mayLeave, paceHours } from "./health/limits";
import { canOptOut, withOptOut } from "./health/opt-out";
import { getFeature } from "./settings";

/*
 * What the features have to say about an email at the two moments that matter: just before it leaves,
 * and just after. Nothing here does anything while the features are off.
 */

type Box = typeof mailbox.$inferSelect;
type Row = typeof outgoing.$inferSelect;
type Extra = { html: string; text: string; headers: Record<string, string> };
export type Release = { go: true; extra: Extra | null } | { go: false };

/** Fetches the latest mail, so an answer that came in a moment ago is seen. */
export async function refreshMailbox(db: Db, box: Box) {
  if (box.provider === "gmail") await pullChanges(db, gmailFor(box), box);
}

/** The person looks at it in Drafts, with the reason. */
const giveBack = (db: Db, row: Row, error: string) =>
  db
    .update(outgoing)
    .set({ status: "failed", claimedAt: null, error })
    .where(and(eq(outgoing.id, row.id), eq(outgoing.status, "sending")));

type Options = { now?: Date; refresh?: typeof refreshMailbox };
export async function beforeSending(
  db: Db,
  row: Row,
  box: Box,
  options: Options = {},
): Promise<Release> {
  try {
    return await decide(db, row, box, options);
  } catch (error) {
    // Nothing has left yet, so it can wait a moment and be looked at again.
    console.error("An email could not be checked before sending, will try again:", error);
    await db
      .update(outgoing)
      .set({ status: "queued", claimedAt: null, sendAt: new Date(Date.now() + 60_000) })
      .where(and(eq(outgoing.id, row.id), eq(outgoing.status, "sending")));
    return { go: false };
  }
}

async function decide(
  db: Db,
  row: Row,
  box: Box,
  { now = new Date(), refresh = refreshMailbox }: Options,
): Promise<Release> {
  const [step] = await db
    .select({ mail: followUpMail, run: followUp })
    .from(followUpMail)
    .innerJoin(followUp, eq(followUp.id, followUpMail.followUpId))
    .where(eq(followUpMail.outgoingId, row.id));
  // Drafts that the person opened and sent themselves are their own mail.
  const followsUp = step?.mail.state === "queued";
  const followups = await getFeature(db, box.userId, "followups");
  if (step && followsUp) {
    if (!followups.on) {
      // Turned off in the meantime, so it waits for the person like any other.
      await db.delete(outgoing).where(eq(outgoing.id, row.id));
      await db
        .update(followUpMail)
        .set({ state: "ready" })
        .where(eq(followUpMail.outgoingId, row.id));
      await db.update(followUp).set({ state: "asking" }).where(eq(followUp.id, step.run.id));
      return { go: false };
    }
    try {
      await refresh(db, box);
    } catch (error) {
      // Without the latest mail nobody knows whether they answered. A few minutes don't matter.
      console.error("The mailbox could not be read before a follow-up:", error);
      await holdUntil(db, row, new Date(now.getTime() + 10 * 60_000), "gap", now);
      return { go: false };
    }
    if ((await review(db, step.run, followups.settings, now, { claimed: true })) !== "go")
      return { go: false };
  }

  const health = await getFeature(db, box.userId, "health");
  if (!health.on) return { go: true, extra: null };
  // An answer the agent writes in a conversation is not mass mail.
  const automatic = followsUp || (row.taskId !== null && row.threadId === null);
  const prefs = await getPreferences(db, box.userId);
  const hours = followsUp ? await hoursFor(db, box.userId, followups.settings) : paceHours(prefs);
  const verdict = await mayLeave(db, box, row, health.settings, hours, { automatic, now });
  if (!verdict.go) {
    if ("never" in verdict)
      await giveBack(db, row, `${verdict.never} is on your never write to list.`);
    else await holdUntil(db, row, verdict.until, verdict.why, now);
    return { go: false };
  }
  await db.delete(heldMail).where(eq(heldMail.outgoingId, row.id));

  const [to, ...others] = [...row.to, ...row.cc, ...row.bcc];
  const { optOut, optOutFor } = health.settings;
  // The link is about one person, so it only goes into mail to one person.
  if (!optOut || !automatic || !to || others.length || !canOptOut())
    return { go: true, extra: null };
  const many = await isOneOfMany(db, row.taskId ?? (await taskBehind(db, step?.run.threadId)));
  return {
    go: true,
    extra:
      optOutFor === "automatic" || many ? withOptOut(health.settings, box.id, to.address) : null,
  };
}

const MANY = 3;
/** Whether a task of the agent wrote to several people. */
export async function isOneOfMany(db: Db, taskId: string | null) {
  if (!taskId) return false;
  const [found] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(outgoing)
    .where(
      and(eq(outgoing.taskId, taskId), inArray(outgoing.status, ["queued", "sending", "sent"])),
    );
  return (found?.n ?? 0) >= MANY;
}
/** The task that sent the first email of a conversation, for its follow-ups. */
async function taskBehind(db: Db, threadId?: string) {
  if (!threadId) return null;
  const [found] = await db
    .select({ taskId: outgoing.taskId })
    .from(outgoing)
    .where(
      and(
        eq(outgoing.threadId, threadId),
        eq(outgoing.status, "sent"),
        sql`${outgoing.taskId} is not null`,
      ),
    )
    .limit(1);
  return found?.taskId ?? null;
}

/** It has left. A problem here must never make it look as if it had not. */
export async function afterSending(db: Db, row: Row, box: Box, now = new Date()) {
  try {
    if (await stepSent(db, row.id, now)) return;
    await startAfterSending(db, row, box, now);
    await db.delete(followUpChoice).where(eq(followUpChoice.outgoingId, row.id));
  } catch (error) {
    console.error("The follow-ups for a sent email were not updated:", error);
  }
}
