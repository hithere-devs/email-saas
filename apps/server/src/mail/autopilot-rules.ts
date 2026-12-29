import { and, desc, eq, gt, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import { activity, mailbox, type RuleAction, rule, thread, type Undo } from "../db/schema";
import { findMailbox, inView, may, ownedBy } from "./access";
import { withDone } from "./threads";

type Thread = typeof thread.$inferSelect;
type Rule = typeof rule.$inferSelect;

/**
 * Older mail is left as it is, so connecting a large mailbox does not start a huge job.
 * Mail in the inbox that seems to want something is the exception: autopilot reads it at any age.
 */
export const LOOK_BACK_DAYS = 14;
export const lookBack = (now = new Date()) => new Date(now.getTime() - LOOK_BACK_DAYS * 86_400_000);

/** Open mail that the simple rules, or an earlier reading, say someone has to act on. */
export const wantsSomething = and(
  eq(thread.status, "inbox"),
  inArray(thread.lane, ["reply", "waiting"]),
) as SQL;

/** What autopilot still has to read. Counting and reading share this, so the count is true. */
export const toRead = (now?: Date) =>
  and(isNull(thread.preparedAt), or(gt(thread.lastMessageAt, lookBack(now)), wantsSomething));

const laneNames = { reply: "Reply", waiting: "Waiting", read: "Read", rest: "Rest" };

export function describeAction(action: RuleAction) {
  const parts = [
    action.status === "done" && "Mark done",
    action.lane && `Move to ${laneNames[action.lane]}`,
    action.starred && "Star",
    action.label && `Label "${action.label}"`,
  ].filter((part) => part !== false && part !== undefined && part !== "");
  return parts.join(", ");
}

/** Their own rules, and those of a shared mailbox they manage. */
export const ruleOf = (userId: string) =>
  or(eq(rule.userId, userId), may(userId, "manage", rule.mailboxId)) as SQL;

export const listRules = (db: Db, userId: string, mailboxId?: string) =>
  db
    .select()
    .from(rule)
    .where(
      and(
        ruleOf(userId),
        mailboxId ? or(isNull(rule.mailboxId), eq(rule.mailboxId, mailboxId)) : undefined,
      ),
    )
    .orderBy(desc(rule.createdAt));

/** Works out what a rule changes on a thread, and what it looked like before. */
function changesFrom(before: Thread, action: RuleAction) {
  const patch: Omit<Undo, "snoozedUntil"> = {};
  if (action.status && before.status === "inbox")
    Object.assign(patch, { status: action.status, unread: false });
  if (action.lane && before.lane !== action.lane) patch.lane = action.lane;
  if (action.starred && !before.starred) patch.starred = true;
  if (action.label && !before.labels.includes(action.label))
    patch.labels = [...before.labels, action.label];
  const undo = Object.fromEntries(
    Object.keys(patch).map((key) => [key, before[key as keyof typeof before]]),
  ) as Undo;
  return { patch, undo };
}

/** Applies rules to one thread. Every change is logged so it can be undone. */
export async function applyRules(
  db: Db,
  threadId: string,
  rules: Pick<Rule, "id" | "text" | "action">[],
) {
  for (const { id, text, action } of rules) {
    const [current] = await db.select().from(thread).where(eq(thread.id, threadId));
    if (!current || !["inbox", "done"].includes(current.status)) return;
    const { patch, undo } = changesFrom(current, action);
    if (!Object.keys(patch).length) continue;
    await db.update(thread).set(withDone(patch)).where(eq(thread.id, threadId));
    await db
      .insert(activity)
      .values({ threadId, text: `${describeAction(action)}, because of "${text}"`, before: undo });
    await db
      .update(rule)
      .set({ uses: sql`${rule.uses} + 1` })
      .where(eq(rule.id, id));
  }
}

/** Rules about a sender. These run the moment mail arrives and need no AI. */
export async function applySenderRules(db: Db, threadId: string, address: string) {
  const rows = await db
    .select({ rule })
    .from(rule)
    .innerJoin(mailbox, eq(mailbox.userId, rule.userId))
    .innerJoin(thread, eq(thread.mailboxId, mailbox.id))
    .where(
      and(
        eq(thread.id, threadId),
        eq(rule.enabled, true),
        eq(mailbox.autopilotOn, true),
        or(isNull(rule.mailboxId), eq(rule.mailboxId, mailbox.id)),
        sql`lower(${rule.fromAddress}) = ${address.toLowerCase()}`,
      ),
    );
  await applyRules(
    db,
    threadId,
    rows.map((row) => row.rule),
  );
}

/**
 * Saves a rule. One for a shared mailbox belongs to its owner, because autopilot works there once,
 * with the owner's rules. Null when they may not make rules for that mailbox.
 */
export async function saveRule(
  db: Db,
  userId: string,
  input: {
    text: string;
    fromAddress: string | null;
    action: RuleAction;
    applyTo: string[];
    mailboxId?: string | null;
  },
) {
  const { applyTo, ...values } = input;
  const box = input.mailboxId ? await findMailbox(db, userId, input.mailboxId, "manage") : null;
  if (input.mailboxId && !box) return null;
  const [saved] = await db
    .insert(rule)
    .values({ userId: box?.userId ?? userId, ...values })
    .returning();
  if (!saved) throw new Error("The rule was not saved.");
  if (applyTo.length) {
    const mine = await db
      .select({ id: thread.id })
      .from(thread)
      .where(
        and(
          inArray(thread.id, applyTo),
          saved.mailboxId
            ? eq(thread.mailboxId, saved.mailboxId)
            : ownedBy(db, userId, thread.mailboxId),
        ),
      );
    for (const { id } of mine) await applyRules(db, id, [saved]);
  }
  return { id: saved.id };
}

export async function listActivity(db: Db, userId: string, mailboxId?: string) {
  return db
    .select({
      id: activity.id,
      threadId: activity.threadId,
      mailboxId: thread.mailboxId,
      subject: thread.subject,
      text: activity.text,
      createdAt: activity.createdAt,
      undone: activity.undone,
    })
    .from(activity)
    .innerJoin(thread, eq(thread.id, activity.threadId))
    .where(inView(db, userId, mailboxId, thread.mailboxId))
    .orderBy(desc(activity.createdAt))
    .limit(100);
}

export async function undoActivity(db: Db, userId: string, id: string) {
  const [found] = await db
    .select({ before: activity.before, threadId: activity.threadId })
    .from(activity)
    .innerJoin(thread, eq(thread.id, activity.threadId))
    .where(
      and(eq(activity.id, id), eq(activity.undone, false), may(userId, "answer", thread.mailboxId)),
    );
  if (!found) return false;
  const { snoozedUntil, ...before } = found.before;
  const back = {
    ...before,
    ...(snoozedUntil !== undefined && {
      snoozedUntil: snoozedUntil ? new Date(snoozedUntil) : null,
    }),
  };
  if (Object.keys(back).length)
    await db.update(thread).set(withDone(back)).where(eq(thread.id, found.threadId));
  await db.update(activity).set({ undone: true }).where(eq(activity.id, id));
  return true;
}
