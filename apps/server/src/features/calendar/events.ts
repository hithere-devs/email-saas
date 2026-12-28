import { and, eq, gt, gte, inArray, isNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  calendar,
  calendarEvent,
  calendarSource,
  type EventAnswer,
  type Guest,
} from "../../db/schema";
import { lastMoment, occurrences } from "./repeat";
import { addDays, DAY, dayStart } from "./time";

export type EventRow = typeof calendarEvent.$inferSelect;
export type CalendarRow = typeof calendar.$inferSelect;

/** One time something happens, the way screens and tools need it. */
export type Happening = {
  /** Different for each time of a series. */
  key: string;
  id: string;
  calendarId: string;
  /** For whole days: from the start of the first to the end of the last, where the person is. */
  start: Date;
  end: Date;
  allDay: boolean;
  /** First and last day, for whole days only. They stay the same wherever the person goes. */
  day: string | null;
  lastDay: string | null;
  title: string;
  place: string;
  link: string | null;
  status: EventRow["status"];
  answer: EventAnswer | null;
  guests: number;
  free: boolean;
  repeats: boolean;
  /** When it was planned, for changing one time of a series. Empty for single events. */
  original: string;
  held: boolean;
  mine: boolean;
  threadId: string | null;
  remindBefore: number | null;
};

/** Every query about events goes through here, so nobody reaches someone else's calendar. */
const ownCalendars = (db: Db, userId: string, only?: SQL) =>
  db
    .select({ id: calendar.id })
    .from(calendar)
    .where(and(eq(calendar.userId, userId), only));

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

function happening(
  row: EventRow,
  at: { startAt: Date; endAt: Date },
  original: string,
  repeats: boolean,
  zone: string,
): Happening {
  const day = row.allDay ? isoDay(at.startAt) : null;
  const after = row.allDay ? isoDay(at.endAt) : null;
  return {
    key: original ? `${row.id} ${original}` : row.id,
    id: row.id,
    calendarId: row.calendarId,
    start: day ? dayStart(day, zone) : at.startAt,
    end: after ? dayStart(after, zone) : at.endAt,
    allDay: row.allDay,
    day,
    lastDay: after && addDays(after, -1),
    title: row.title,
    place: row.place,
    link: row.link,
    status: row.status,
    answer: row.answer,
    guests: row.guests.length,
    free: row.free,
    repeats,
    original,
    held: Boolean(row.heldUntil),
    mine: row.mine,
    threadId: row.threadId,
    remindBefore: row.remindBefore,
  };
}

type Window = {
  from: Date;
  to: Date;
  /** Where the person is, because whole days begin there. */
  zone: string;
  only?: "shown" | "busy";
  declined?: boolean;
};

/** What happens between two moments, in order. The same event in two calendars shows once. */
export async function happenings(
  db: Db,
  userId: string,
  { from, to, zone, only, declined = false }: Window,
): Promise<Happening[]> {
  const calendars = ownCalendars(
    db,
    userId,
    only === "shown"
      ? eq(calendar.shown, true)
      : only === "busy"
        ? eq(calendar.busy, true)
        : undefined,
  );
  // A day on either side, because whole days are stored without a place on earth.
  const early = new Date(from.getTime() - DAY);
  const late = new Date(to.getTime() + DAY);
  const inWindow = await db
    .select()
    .from(calendarEvent)
    .where(
      and(
        inArray(calendarEvent.calendarId, calendars),
        lt(calendarEvent.startAt, late),
        or(isNull(calendarEvent.until), gt(calendarEvent.until, early)),
      ),
    );
  const series = inWindow.filter((row) => !row.original && row.rules.length);
  // Times that were moved out of this window still have to be left out of it.
  const changed = series.length
    ? await db
        .select()
        .from(calendarEvent)
        .where(
          and(
            inArray(calendarEvent.calendarId, calendars),
            ne(calendarEvent.original, ""),
            inArray(calendarEvent.uid, [...new Set(series.map((row) => row.uid))]),
          ),
        )
    : [];
  const changes = new Set(changed.map((row) => `${row.calendarId} ${row.uid} ${row.original}`));
  const found: Happening[] = [];
  for (const row of inWindow) {
    if (row.status === "cancelled" || (!declined && row.answer === "no")) continue;
    if (row.original || !row.rules.length) {
      found.push(happening(row, row, row.original, Boolean(row.original), zone));
      continue;
    }
    for (const at of occurrences(row, early, late))
      if (!changes.has(`${row.calendarId} ${row.uid} ${at.original}`))
        found.push(happening(row, at, at.original, true, zone));
  }
  const uidOf = new Map(inWindow.map((row) => [row.id, row.uid]));
  const seen = new Map<string, Happening>();
  for (const h of found) {
    if (h.start >= to || (h.end <= from && h.start < from)) continue;
    const same = `${uidOf.get(h.id)} ${h.start.getTime()}`;
    const before = seen.get(same);
    // The copy the person can do most with wins.
    if (!before || Number(h.mine) > Number(before.mine)) seen.set(same, h);
  }
  return [...seen.values()].sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() ||
      Number(b.allDay) - Number(a.allDay) ||
      a.title.localeCompare(b.title),
  );
}

export async function findEvent(db: Db, userId: string, id: string) {
  const [found] = await db
    .select({ event: calendarEvent, calendar, source: calendarSource })
    .from(calendarEvent)
    .innerJoin(calendar, eq(calendar.id, calendarEvent.calendarId))
    .innerJoin(calendarSource, eq(calendarSource.id, calendar.sourceId))
    .where(and(eq(calendarEvent.id, id), eq(calendar.userId, userId)));
  return found ?? null;
}
export type Found = NonNullable<Awaited<ReturnType<typeof findEvent>>>;

export async function findCalendar(db: Db, userId: string, id: string) {
  const [found] = await db
    .select({ calendar, source: calendarSource })
    .from(calendar)
    .innerJoin(calendarSource, eq(calendarSource.id, calendar.sourceId))
    .where(and(eq(calendar.id, id), eq(calendar.userId, userId)));
  return found ?? null;
}

/** Where new events go: the one that was chosen, or else the main one that can be written to. */
export async function calendarForNew(db: Db, userId: string, chosen?: string) {
  if (chosen) {
    const found = await findCalendar(db, userId, chosen);
    if (found?.calendar.canWrite) return found;
  }
  const [first] = await db
    .select({ calendar, source: calendarSource })
    .from(calendar)
    .innerJoin(calendarSource, eq(calendarSource.id, calendar.sourceId))
    .where(and(eq(calendar.userId, userId), eq(calendar.canWrite, true)))
    .orderBy(sql`${calendar.main} desc`, calendar.createdAt)
    .limit(1);
  return first ?? null;
}

export type NewEvent = Omit<typeof calendarEvent.$inferInsert, "id" | "until">;

/** Saves events the way they are now somewhere else. What only this app knows about them stays. */
export async function saveEvents(db: Db, rows: NewEvent[]) {
  const saved: EventRow[] = [];
  // One by one, because a feed may name the same event twice.
  for (const row of rows) {
    const values = {
      ...row,
      guests: row.guests as Guest[] | undefined,
      updatedAt: new Date(),
      until: lastMoment({
        allDay: row.allDay ?? false,
        startAt: row.startAt,
        endAt: row.endAt,
        timeZone: row.timeZone ?? "UTC",
        rules: row.rules ?? [],
      }),
    };
    const [one] = await db
      .insert(calendarEvent)
      .values(values)
      .onConflictDoUpdate({
        target: [calendarEvent.calendarId, calendarEvent.uid, calendarEvent.original],
        set: values,
      })
      .returning();
    if (one) saved.push(one);
  }
  return saved;
}

/** Removes a whole series with the times that were changed in it. */
export const removeEvent = (db: Db, row: Pick<EventRow, "calendarId" | "uid" | "original">) =>
  db
    .delete(calendarEvent)
    .where(
      and(
        eq(calendarEvent.calendarId, row.calendarId),
        eq(calendarEvent.uid, row.uid),
        row.original ? eq(calendarEvent.original, row.original) : undefined,
      ),
    );

/** The person's copies of an event, by the name every calendar program uses for it. */
export const eventsNamed = (db: Db, userId: string, uid: string, original?: string) =>
  db
    .select({ event: calendarEvent, calendar, source: calendarSource })
    .from(calendarEvent)
    .innerJoin(calendar, eq(calendar.id, calendarEvent.calendarId))
    .innerJoin(calendarSource, eq(calendarSource.id, calendar.sourceId))
    .where(
      and(
        eq(calendar.userId, userId),
        eq(calendarEvent.uid, uid),
        original === undefined ? undefined : eq(calendarEvent.original, original),
      ),
    )
    .orderBy(sql`${calendar.main} desc`, sql`${calendar.canWrite} desc`);

export const comingSince = (date: Date) =>
  or(isNull(calendarEvent.until), gte(calendarEvent.until, date));
