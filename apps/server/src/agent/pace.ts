import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { fromLocal } from "../ai/clock";
import type { Db } from "../db";
import { agentTask, message, outgoing, type Person } from "../db/schema";
import { carefulTimes } from "../features/health/limits";
import { ownedBy } from "../mail/access";
import { holdMail, note } from "./tasks";
import type { Context } from "./tool";

const DAY = 86_400_000;
export const localDay = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(date);
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());
export const nextDay = (day: string) =>
  new Date(new Date(`${day}T12:00:00Z`).getTime() + DAY).toISOString().slice(0, 10);

/** A full hour on a day, on the clock of the person. 24 is midnight at its end. */
export const hourOn = (day: string, hour: number, timeZone: string) =>
  fromLocal(
    `${hour === 24 ? nextDay(day) : day}T${String(hour % 24).padStart(2, "0")}:00`,
    timeZone,
  ) as Date;

type Pace = {
  perDay: number;
  fromHour: number;
  toHour: number;
  weekends: boolean;
  timeZone: string;
};
/** Times for a number of emails: inside the hours of the day, evenly apart, never over the limit. */
export function spread(
  count: number,
  start: Date,
  pace: Pace,
  planned = new Map<string, number>(),
) {
  const { perDay, fromHour, toHour, weekends, timeZone } = pace;
  const hour = (day: string, h: number) => hourOn(day, h, timeZone);
  const times: Date[] = [];
  let day = localDay(start, timeZone);
  while (times.length < count) {
    const opens = Math.max(hour(day, fromHour).getTime(), start.getTime());
    const closes = hour(day, toHour).getTime();
    const room = Math.max(0, perDay - (planned.get(day) ?? 0));
    if (opens < closes && room > 0 && (weekends || !isWeekend(day))) {
      const today = Math.min(room, count - times.length);
      // As if the whole day were full, so a short list does not take all day either.
      const gap = Math.min((closes - opens) / today, ((toHour - fromHour) * 3_600_000) / perDay);
      for (let i = 0; i < today; i++) times.push(new Date(opens + Math.floor(i * gap)));
    }
    day = nextDay(day);
  }
  return times;
}

/** Counts what is already planned from here, so two tasks together stay within the limit. */
export async function paceTimes(
  { db, userId, prefs }: Pick<Context, "db" | "userId" | "prefs">,
  mails: { mailboxId: string; to: Person[] }[],
  start: Date,
) {
  const { sendPerDay, sendFromHour, sendToHour, sendWeekends, timeZone } = prefs;
  // With sender health on, every mailbox also has limits of its own.
  const careful = await carefulTimes(db, userId, prefs, mails, start);
  if (careful) return careful;
  const rows = await db
    .select({ at: outgoing.sendAt })
    .from(outgoing)
    .where(
      and(
        ownedBy(db, userId, outgoing.mailboxId),
        inArray(outgoing.status, ["queued", "sending", "sent"]),
        gte(outgoing.sendAt, new Date(start.getTime() - DAY)),
      ),
    );
  const planned = new Map<string, number>();
  for (const { at } of rows) {
    if (!at) continue;
    const day = localDay(at, timeZone);
    planned.set(day, (planned.get(day) ?? 0) + 1);
  }
  const pace = {
    perDay: sendPerDay,
    fromHour: sendFromHour,
    toHour: sendToHour,
    weekends: sendWeekends,
    timeZone,
  };
  return spread(mails.length, start, pace, planned);
}

const BOUNCES = 3;
/** Stops a batch when several emails could not be delivered, because that harms the sender's name. */
export async function stopBouncing(db: Db) {
  const batches = await db
    .selectDistinct({ id: agentTask.id, since: agentTask.createdAt })
    .from(outgoing)
    .innerJoin(agentTask, eq(agentTask.id, outgoing.taskId))
    .where(eq(outgoing.status, "queued"));
  for (const { id, since } of batches) {
    const [found] = await db
      .select({ count: sql<number>`count(distinct ${message.id})::int` })
      .from(message)
      .innerJoin(outgoing, eq(outgoing.threadId, message.threadId))
      .where(
        and(
          eq(outgoing.taskId, id),
          eq(outgoing.status, "sent"),
          eq(message.outgoing, true),
          gte(message.sentAt, since),
          sql`"message"."delivery" @> '[{"state":"failed"}]'::jsonb`,
        ),
      );
    if ((found?.count ?? 0) < BOUNCES) continue;
    const held = await holdMail(db, id);
    if (held)
      await note(
        db,
        id,
        `Sending stopped, because ${found?.count} emails could not be delivered. ${held} emails are back in Drafts. Check the list before you go on.`,
      );
  }
}
