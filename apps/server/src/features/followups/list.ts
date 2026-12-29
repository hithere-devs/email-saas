import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { followUp, followUpMail, message, outgoing, thread } from "../../db/schema";
import { inView, ownedBy } from "../../mail/access";
import { notFinished } from "./runs";

const DAY = 86_400_000;

const row = {
  id: followUp.id,
  threadId: followUp.threadId,
  mailboxId: followUp.mailboxId,
  planId: followUp.planId,
  planName: followUp.planName,
  steps: followUp.steps,
  mode: followUp.mode,
  state: followUp.state,
  result: followUp.result,
  note: followUp.note,
  step: followUp.step,
  sent: followUp.sent,
  dueAt: followUp.dueAt,
  startedAt: followUp.startedAt,
  finishedAt: followUp.finishedAt,
  subject: thread.subject,
  people: thread.people,
};

/** Adds what was written for the step a plan is at, and when it leaves if it is on its way. */
async function withMail<R extends { id: string; step: number }>(db: Db, rows: R[]) {
  const mails = rows.length
    ? await db
        .select({
          followUpId: followUpMail.followUpId,
          step: followUpMail.step,
          subject: followUpMail.subject,
          text: followUpMail.text,
          state: followUpMail.state,
          note: followUpMail.note,
          at: followUpMail.at,
          outgoingId: followUpMail.outgoingId,
          sendAt: outgoing.sendAt,
        })
        .from(followUpMail)
        .leftJoin(outgoing, eq(outgoing.id, followUpMail.outgoingId))
        .where(
          inArray(
            followUpMail.followUpId,
            rows.map((r) => r.id),
          ),
        )
        .orderBy(asc(followUpMail.step))
    : [];
  return rows.map((r) => {
    const all = mails.filter((m) => m.followUpId === r.id).map(({ followUpId: _, ...m }) => m);
    return {
      ...r,
      mail: all.find((m) => m.step === r.step) ?? null,
      /** The steps so far: what was sent, and what was left out and why. */
      past: all
        .filter((m) => m.state === "sent" || m.state === "skipped")
        .map(({ step, state, note, at, subject, text }) => ({
          step,
          state,
          note,
          at,
          subject,
          text,
        })),
    };
  });
}

export async function listRuns(db: Db, userId: string, mailboxId?: string, now = new Date()) {
  const mine = and(eq(followUp.userId, userId), inView(db, userId, mailboxId, followUp.mailboxId));
  const [open, finished] = await Promise.all([
    db
      .select(row)
      .from(followUp)
      .innerJoin(thread, eq(thread.id, followUp.threadId))
      .where(and(mine, notFinished))
      .orderBy(asc(followUp.dueAt))
      .limit(500),
    db
      .select(row)
      .from(followUp)
      .innerJoin(thread, eq(thread.id, followUp.threadId))
      .where(
        and(
          mine,
          eq(followUp.state, "finished"),
          sql`${followUp.result} <> 'replaced'`,
          gte(followUp.finishedAt, new Date(now.getTime() - 60 * DAY)),
        ),
      )
      .orderBy(desc(followUp.finishedAt))
      .limit(100),
  ]);
  const all = await withMail(db, [...open, ...finished]);
  const is = (...states: string[]) => all.filter((r) => states.includes(r.state));
  return {
    waiting: is("asking", "drafted"),
    coming: is("running", "queued"),
    finished: is("finished"),
  };
}
export type RunRow = Awaited<ReturnType<typeof listRuns>>["waiting"][number];

/** What each plan has brought, over the last 90 days. */
export async function planNumbers(db: Db, userId: string, now = new Date()) {
  const rows = await db
    .select({
      planId: followUp.planId,
      started: sql<number>`count(*)::int`,
      going: sql<number>`(count(*) filter (where ${followUp.state} <> 'finished'))::int`,
      answered: sql<number>`(count(*) filter (where ${followUp.result} = 'answered'))::int`,
      /** Answers after no follow-up, after the first, after the second, and so on. */
      after: sql<number[]>`array[${sql.join(
        [0, 1, 2, 3, 4, 5, 6].map(
          (n) =>
            sql`count(*) filter (where ${followUp.result} = 'answered' and ${followUp.sent} = ${sql.raw(String(n))})`,
        ),
        sql`, `,
      )}]::int[]`,
    })
    .from(followUp)
    .where(
      and(
        eq(followUp.userId, userId),
        gte(followUp.createdAt, new Date(now.getTime() - 90 * DAY)),
        sql`${followUp.result} is distinct from 'replaced'`,
      ),
    )
    .groupBy(followUp.planId);
  return rows;
}

/** The plan at work on a conversation, or the latest one that ended. */
export async function runOf(db: Db, userId: string, threadId: string) {
  const [found] = await db
    .select(row)
    .from(followUp)
    .innerJoin(thread, eq(thread.id, followUp.threadId))
    .where(
      and(
        eq(followUp.userId, userId),
        // Also when it is about a conversation that a step started.
        sql`${threadId} = any(${followUp.threadIds})`,
        sql`${followUp.result} is distinct from 'replaced'`,
      ),
    )
    .orderBy(sql`${followUp.state} = 'finished'`, desc(followUp.createdAt))
    .limit(1);
  return found ? ((await withMail(db, [found]))[0] ?? null) : null;
}

/** Only what a list of sent mail needs: which conversations have a plan, and when it is due. */
export const runningOnes = (db: Db, userId: string, mailboxId?: string) =>
  db
    .select({
      id: followUp.id,
      threadId: followUp.threadId,
      state: followUp.state,
      dueAt: followUp.dueAt,
      step: followUp.step,
      total: sql<number>`jsonb_array_length(${followUp.steps})::int`,
    })
    .from(followUp)
    .where(
      and(
        eq(followUp.userId, userId),
        notFinished,
        inView(db, userId, mailboxId, followUp.mailboxId),
      ),
    )
    .limit(1000);

/** Whether a follow-up can be started here: something was sent, and nobody answered since. */
export async function canStart(db: Db, userId: string, threadId: string) {
  const messages = await db
    .select({ outgoing: message.outgoing, automated: message.automated })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        eq(message.threadId, threadId),
        eq(message.away, false),
        ownedBy(db, userId, thread.mailboxId),
      ),
    )
    .orderBy(asc(message.sentAt));
  const last = messages.findLastIndex((m) => m.outgoing);
  return last >= 0 && !messages.slice(last + 1).some((m) => !m.outgoing && !m.automated);
}
