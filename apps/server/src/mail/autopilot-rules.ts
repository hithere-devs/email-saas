import { and, desc, eq, gt, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  activity,
  autopilot,
  mailbox,
  type RuleAction,
  rule,
  thread,
  type Undo,
} from "../db/schema";
import { ownedBy } from "./access";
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

export async function getAutopilot(db: Db, userId: string) {
  const [found] = await db.select().from(autopilot).where(eq(autopilot.userId, userId));
  return (
    found ?? {
      userId,
      enabled: true,
      followUpDays: 3,
      style: "",
      styleBy: null,
      styleAt: null,
      about: "",
      timeZone: "UTC",
    }
  );
}

export async function updateAutopilot(
  db: Db,
  userId: string,
  patch: {
    enabled?: boolean;
    followUpDays?: number;
    style?: string;
    about?: string;
    timeZone?: string;
  },
) {
  // An emptied style goes back to being learned from sent mail.
  const style =
    patch.style === undefined
      ? {}
      : { styleBy: patch.style.trim() ? ("person" as const) : null, styleAt: null };
  const values = { ...patch, ...style };
  await db
    .insert(autopilot)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: autopilot.userId, set: { userId, ...values } });
}

export const listRules = (db: Db, userId: string) =>
  db.select().from(rule).where(eq(rule.userId, userId)).orderBy(desc(rule.createdAt));

/** Works out what a rule changes on a thread, and what it looked like before. */
function changesFrom(before: Thread, action: RuleAction) {
  const patch: Undo = {};
  if (action.status && before.status === "inbox")
    Object.assign(patch, { status: action.status, unread: false });
  if (action.lane && before.lane !== action.lane) patch.lane = action.lane;
  if (action.starred && !before.starred) patch.starred = true;
  if (action.label && !before.labels.includes(action.label))
    patch.labels = [...before.labels, action.label];
  const undo = Object.fromEntries(
    Object.keys(patch).map((key) => [key, before[key as keyof Undo]]),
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
    if (!current || current.status === "trash") return;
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
    .leftJoin(autopilot, eq(autopilot.userId, rule.userId))
    .where(
      and(
        eq(thread.id, threadId),
        eq(rule.enabled, true),
        // People who never opened the settings have autopilot on.
        sql`coalesce(${autopilot.enabled}, true)`,
        sql`lower(${rule.fromAddress}) = ${address.toLowerCase()}`,
      ),
    );
  await applyRules(
    db,
    threadId,
    rows.map((row) => row.rule),
  );
}

export async function saveRule(
  db: Db,
  userId: string,
  input: { text: string; fromAddress: string | null; action: RuleAction; applyTo: string[] },
) {
  const { applyTo, ...values } = input;
  const [saved] = await db
    .insert(rule)
    .values({ userId, ...values })
    .returning();
  if (!saved) throw new Error("The rule was not saved.");
  if (applyTo.length) {
    const mine = await db
      .select({ id: thread.id })
      .from(thread)
      .where(and(inArray(thread.id, applyTo), ownedBy(db, userId, thread.mailboxId)));
    for (const { id } of mine) await applyRules(db, id, [saved]);
  }
  return { id: saved.id };
}

export async function listActivity(db: Db, userId: string) {
  return db
    .select({
      id: activity.id,
      threadId: activity.threadId,
      subject: thread.subject,
      text: activity.text,
      createdAt: activity.createdAt,
      undone: activity.undone,
    })
    .from(activity)
    .innerJoin(thread, eq(thread.id, activity.threadId))
    .where(ownedBy(db, userId, thread.mailboxId))
    .orderBy(desc(activity.createdAt))
    .limit(100);
}

export async function undoActivity(db: Db, userId: string, id: string) {
  const [found] = await db
    .select({ before: activity.before, threadId: activity.threadId })
    .from(activity)
    .innerJoin(thread, eq(thread.id, activity.threadId))
    .where(
      and(eq(activity.id, id), eq(activity.undone, false), ownedBy(db, userId, thread.mailboxId)),
    );
  if (!found) return false;
  if (Object.keys(found.before).length)
    await db.update(thread).set(withDone(found.before)).where(eq(thread.id, found.threadId));
  await db.update(activity).set({ undone: true }).where(eq(activity.id, id));
  return true;
}
