import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { heldMail, mailbox, message, outgoing, senderPause, thread } from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import { tell } from "../phone/tell";
import { type FeatureSettings, usersWith } from "../settings";
import { checkMailbox, dueForCheck } from "./check";
import { mailRows, paceHours, Slots } from "./limits";
import { fillFromFailures } from "./never";

const DAY = 86_400_000;
/** One or two failures in a short list are bad luck, not a pattern. */
const LEAST_FAILURES = 3;

/** Stops automatic mail from a mailbox when too much of the latest could not be delivered. */
export async function watchFailures(
  db: Db,
  userId: string,
  { onFailures, failPercent, failWindow }: FeatureSettings<"health">,
  now = new Date(),
) {
  if (onFailures === "off") return;
  const boxes = await db.select().from(mailbox).where(eq(mailbox.userId, userId));
  const pauses = await db
    .select()
    .from(senderPause)
    .where(
      inArray(
        senderPause.mailboxId,
        boxes.map((b) => b.id),
      ),
    );
  for (const box of boxes) {
    const before = pauses.find((p) => p.mailboxId === box.id);
    if (before && before.state !== "over") continue;
    const since = before?.overAt ?? new Date(now.getTime() - 30 * DAY);
    const latest = await db
      .select({
        failed: sql<boolean>`"message"."delivery" @> '[{"state":"failed"}]'::jsonb`,
      })
      .from(message)
      .innerJoin(thread, eq(thread.id, message.threadId))
      .where(
        and(eq(thread.mailboxId, box.id), eq(message.outgoing, true), gt(message.sentAt, since)),
      )
      .orderBy(desc(message.sentAt))
      .limit(failWindow);
    const failed = latest.filter((m) => m.failed).length;
    if (failed < LEAST_FAILURES || (failed / latest.length) * 100 < failPercent) continue;
    const state = onFailures === "pause" ? ("paused" as const) : ("warned" as const);
    const values = { state, failed, outOf: latest.length, at: now, overAt: null };
    await db
      .insert(senderPause)
      .values({ mailboxId: box.id, ...values })
      .onConflictDoUpdate({ target: senderPause.mailboxId, set: values });
    await tell(db, userId, {
      kind: "health",
      title: state === "paused" ? "Automatic mail is paused" : "Many emails could not be delivered",
      body: `${failed} of the last ${latest.length} from ${box.label || box.address} did not arrive.`,
      url: "/mail/health",
      tag: `health-${box.id}`,
    });
  }
}

/** The person has looked at it. Mail that waited gets new times. */
export async function goOn(
  db: Db,
  box: { id: string; userId: string },
  settings: FeatureSettings<"health">,
  now = new Date(),
) {
  const [over] = await db
    .update(senderPause)
    .set({ state: "over", overAt: now })
    .where(and(eq(senderPause.mailboxId, box.id), inArray(senderPause.state, ["paused", "warned"])))
    .returning({ state: senderPause.state });
  const held = await db
    .select({ id: outgoing.id, mailboxId: outgoing.mailboxId, to: outgoing.to })
    .from(heldMail)
    .innerJoin(outgoing, eq(outgoing.id, heldMail.outgoingId))
    .where(
      and(
        eq(heldMail.mailboxId, box.id),
        eq(heldMail.why, "paused"),
        eq(outgoing.status, "queued"),
      ),
    )
    .orderBy(outgoing.sendAt);
  if (held.length) {
    const prefs = await getPreferences(db, box.userId);
    const waiting = new Set(held.map((h) => h.id));
    // The ones that wait give up their places first.
    await db
      .update(outgoing)
      .set({ sendAt: now })
      .where(inArray(outgoing.id, [...waiting]));
    const sent = await mailRows(db, [box.id], settings, { now, onlySent: true });
    const slots = new Slots(sent, settings, prefs.timeZone);
    for (const mail of held) {
      const sendAt = slots.take(mail, now, paceHours(prefs));
      await db
        .update(outgoing)
        .set({ sendAt })
        .where(and(eq(outgoing.id, mail.id), eq(outgoing.status, "queued")));
      await db.delete(heldMail).where(eq(heldMail.outgoingId, mail.id));
    }
  }
  return Boolean(over);
}

/** For everyone who has it on: fills the list, watches failures, and looks at domains now and then. */
export async function watchHealth(db: Db, now = new Date()) {
  for (const { userId, settings } of await usersWith(db, "health")) {
    if (settings.fillFailed) await fillFromFailures(db, userId, new Date(now.getTime() - 30 * DAY));
    await watchFailures(db, userId, settings, now);
    const before = new Date(now.getTime() - settings.recheckHours * 3_600_000);
    for (const { box } of await dueForCheck(db, userId, before))
      await checkMailbox(db, box, settings, { now });
  }
  // Only what still waits is of interest.
  await db.delete(heldMail).where(
    inArray(
      heldMail.outgoingId,
      db
        .select({ id: outgoing.id })
        .from(outgoing)
        .where(inArray(outgoing.status, ["sent", "failed", "draft"])),
    ),
  );
}
