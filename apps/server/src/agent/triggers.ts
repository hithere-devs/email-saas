import type { LanguageModel } from "ai";
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { matchRule } from "../ai/prepare";
import type { Db } from "../db";
import { agentArrival, agentTask, agentTrigger, mailbox, message, thread } from "../db/schema";
import { tell } from "../features/phone/tell";
import { findMailbox } from "../mail/access";
import { note, startTask } from "./tasks";
import { ToolProblem } from "./tool";

/* Tasks that start by themselves when a certain email arrives. */

const HOUR = 3_600_000;
/** Two programs that answer each other would otherwise never stop. */
const MOST_AN_HOUR = 20;
const MAX_ATTEMPTS = 3;

export type TriggerInput = {
  task: string;
  fromAddress?: string;
  words?: string;
  condition?: string;
  mailboxId?: string | null;
};
const tidy = ({ task, fromAddress = "", words = "", condition = "", mailboxId }: TriggerInput) => {
  const from = fromAddress.trim().toLowerCase();
  if (from && !/^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(from))
    throw new ToolProblem("Give a full address, or everyone at a place, like @acme.com.");
  if (!from && !words.trim() && !condition.trim())
    throw new ToolProblem("Say which mail starts it: from whom, with which words, or what kind.");
  return {
    task: task.trim(),
    fromAddress: from,
    words: words.trim(),
    condition: condition.trim(),
    mailboxId: mailboxId || null,
  };
};

export async function saveTrigger(db: Db, userId: string, input: TriggerInput, id?: string) {
  const values = tidy(input);
  // Only mail of the person's own mailboxes starts their tasks.
  if (values.mailboxId && !(await findMailbox(db, userId, values.mailboxId))) return null;
  const [saved] = id
    ? await db
        .update(agentTrigger)
        .set(values)
        .where(and(eq(agentTrigger.id, id), eq(agentTrigger.userId, userId)))
        .returning()
    : await db
        .insert(agentTrigger)
        .values({ userId, ...values })
        .returning();
  return saved ?? null;
}

export const listTriggers = (db: Db, userId: string) =>
  db
    .select()
    .from(agentTrigger)
    .where(eq(agentTrigger.userId, userId))
    .orderBy(asc(agentTrigger.createdAt));

export async function switchTrigger(db: Db, userId: string, id: string, enabled: boolean) {
  const [saved] = await db
    .update(agentTrigger)
    .set({ enabled, ...(enabled && { problem: null }) })
    .where(and(eq(agentTrigger.id, id), eq(agentTrigger.userId, userId)))
    .returning({ id: agentTrigger.id });
  return saved ?? null;
}
export async function removeTrigger(db: Db, userId: string, id: string) {
  const [gone] = await db
    .delete(agentTrigger)
    .where(and(eq(agentTrigger.id, id), eq(agentTrigger.userId, userId)))
    .returning({ id: agentTrigger.id });
  return gone ?? null;
}

type Trigger = typeof agentTrigger.$inferSelect;
type Mail = { from: { name: string; address: string }; subject: string; text: string };

/** Everything about a trigger that needs no model. */
export function fits(trigger: Pick<Trigger, "fromAddress" | "words">, mail: Mail) {
  const from = mail.from.address.toLowerCase();
  if (trigger.fromAddress.startsWith("@") ? !from.endsWith(trigger.fromAddress) : false)
    return false;
  if (trigger.fromAddress && !trigger.fromAddress.startsWith("@") && from !== trigger.fromAddress)
    return false;
  const text = `${mail.subject}\n${mail.text}`.toLowerCase();
  const words = trigger.words.toLowerCase().match(/"[^"]+"|\S+/g) ?? [];
  return words.every((word) => text.includes(word.replaceAll('"', "")));
}

/** Holds the next new email against the triggers. Returns false when none waits. */
export async function startOnMail(db: Db, model: LanguageModel | null, now = new Date()) {
  const next = db
    .select({ id: agentArrival.id })
    .from(agentArrival)
    .where(
      or(
        isNull(agentArrival.claimedAt),
        lt(agentArrival.claimedAt, new Date(now.getTime() - 5 * 60_000)),
      ),
    )
    .orderBy(asc(agentArrival.id))
    .limit(1)
    .for("update", { skipLocked: true });
  const [arrival] = await db
    .update(agentArrival)
    .set({ claimedAt: now, attempts: sql`${agentArrival.attempts} + 1` })
    .where(inArray(agentArrival.id, next))
    .returning();
  if (!arrival) return false;
  const finish = () => db.delete(agentArrival).where(eq(agentArrival.id, arrival.id));
  if (arrival.attempts > MAX_ATTEMPTS) return Boolean(await finish());

  const [found] = await db
    .select({ thread, userId: mailbox.userId })
    .from(thread)
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(eq(thread.id, arrival.threadId));
  const [mail] = await db
    .select()
    .from(message)
    .where(and(eq(message.threadId, arrival.threadId), eq(message.outgoing, false)))
    .orderBy(desc(message.sentAt))
    .limit(1);
  if (!found || !mail) return Boolean(await finish());
  const { userId } = found;
  const { mailboxId } = found.thread;
  const triggers = (await listTriggers(db, userId)).filter(
    (t) => t.enabled && (!t.mailboxId || t.mailboxId === mailboxId) && fits(t, mail),
  );
  for (const trigger of triggers) {
    if (trigger.condition) {
      if (!model) continue;
      const gist = found.thread.summary ?? mail.text;
      const hit = await matchRule(model, trigger.condition, [
        { from: mail.from, subject: mail.subject, gist },
      ]);
      if (!hit.length) continue;
    }
    const [lately] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(agentTask)
      .where(
        and(
          eq(agentTask.triggerId, trigger.id),
          sql`${agentTask.createdAt} > ${new Date(now.getTime() - HOUR).toISOString()}::timestamptz`,
        ),
      );
    if ((lately?.n ?? 0) >= MOST_AN_HOUR) {
      const problem = `It started ${MOST_AN_HOUR} times within an hour, so it was turned off.`;
      await db
        .update(agentTrigger)
        .set({ enabled: false, problem })
        .where(eq(agentTrigger.id, trigger.id));
      await tell(db, userId, {
        kind: "agent",
        title: "A task was turned off",
        body: problem,
        url: "/mail/tasks",
      });
      continue;
    }
    const { id } = await startTask(db, userId, {
      text: `${trigger.task}\n\nThe email it is about: ${arrival.threadId.slice(0, 8)}`,
      mailboxId,
      triggerId: trigger.id,
    });
    await note(db, id, "Started by itself, because of a new email.");
    await db
      .update(agentTrigger)
      .set({ uses: sql`${agentTrigger.uses} + 1`, lastAt: now })
      .where(eq(agentTrigger.id, trigger.id));
  }
  await finish();
  return true;
}
