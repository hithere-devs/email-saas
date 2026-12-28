import { and, eq, gte, ne } from "drizzle-orm";
import type { Db } from "../../db";
import { calendarEvent, type EventAnswer, type Guest, type Person } from "../../db/schema";
import { findMailbox } from "../../mail/access";
import { getPreferences } from "../../mail/preferences";
import { getFeature } from "../settings";
import {
  calendarForNew,
  type EventRow,
  eventsNamed,
  type Found,
  findEvent,
  type NewEvent,
  removeEvent,
  saveEvents,
} from "./events";
import { releaseOffers } from "./free";
import {
  attendee,
  CalendarProblem,
  fromGoogle,
  type GoogleEvent,
  googleFor,
  toGoogle,
} from "./google";
import { originalKey } from "./ics";
import { type OnItsWay, tellGuests, tellOrganizer } from "./mailing";
import { isRule, moveSeries, occurrences, ruleOf, splitAt, type Timing } from "./repeat";
import type { Ways } from "./sources";
import { DAY } from "./time";

/*
 * Changing the calendar. Google's own calendars are changed at Google first, and what it answers is
 * kept here. A calendar that lives here is changed here, and guests hear about it by mail.
 */

export type When =
  | { allDay: false; start: Date; end: Date }
  /** Whole days, the last one included. */
  | { allDay: true; day: string; lastDay: string };
export type EventInput = {
  title: string;
  description: string;
  place: string;
  when: When;
  timeZone: string;
  /** A rule like FREQ=WEEKLY. Null means once. */
  repeat: string | null;
  guests: (Person & { optional?: boolean })[];
  free: boolean;
  remindBefore: number | null;
  /** Makes a Google Meet call. Only Google's calendars can. */
  videoLink: boolean;
};
/** For one time of a series: only that one, that one and all after it, or every one. */
export type Scope = "one" | "after" | "all";
type Options = { tell: boolean; ways?: Ways };
export type Changed = { id: string; mail: OnItsWay | null };

const isGoogle = (found: { source: { kind: string } }) => found.source.kind === "google";
const client = (found: Pick<Found, "source">, ways: Ways = {}) =>
  (ways.connect ?? googleFor)(found.source);

function timing(when: When, timeZone: string): Omit<Timing, "rules"> {
  if (when.allDay) {
    const startAt = new Date(`${when.day}T00:00Z`);
    const endAt = new Date(Date.parse(`${when.lastDay}T00:00Z`) + DAY);
    if (!(endAt > startAt))
      throw new CalendarProblem("refused", "The last day is before the first.");
    return { allDay: true, startAt, endAt, timeZone: "UTC" };
  }
  if (when.end < when.start) throw new CalendarProblem("refused", "It ends before it starts.");
  return { allDay: false, startAt: when.start, endAt: when.end, timeZone };
}
function rulesFor(repeat: string | null) {
  if (!repeat) return [];
  if (!isRule(repeat))
    throw new CalendarProblem("refused", "That way of repeating is not possible.");
  return [`RRULE:${repeat}`];
}
const guestsFor = (list: EventInput["guests"], before: Guest[] = []): Guest[] => {
  const seen = new Set<string>();
  return list.flatMap(({ name, address, optional }) => {
    const key = address.trim().toLowerCase();
    if (!key || seen.has(key)) return [];
    seen.add(key);
    const known = before.find((g) => g.address === key);
    return {
      answer: "none" as EventAnswer,
      ...known,
      name: name || known?.name || "",
      address: key,
      ...(optional && { optional }),
    };
  });
};

export async function createEvent(
  db: Db,
  userId: string,
  input: Partial<EventInput> & Pick<EventInput, "title" | "when">,
  {
    calendarId,
    threadId = null,
    tell,
    ways,
  }: Options & { calendarId?: string; threadId?: string | null },
): Promise<Changed> {
  const { settings } = await getFeature(db, userId, "calendar");
  const target = await calendarForNew(db, userId, calendarId || settings.newIn);
  if (!target)
    throw new CalendarProblem(
      "refused",
      "There is no calendar to put it in. Add one in the settings of the calendar.",
    );
  const zone = input.timeZone ?? (await getPreferences(db, userId)).timeZone;
  const guests = guestsFor(input.guests ?? []);
  const event = {
    title: input.title.trim() || "No title",
    description: input.description ?? "",
    place: input.place ?? "",
    ...timing(input.when, zone),
    rules: rulesFor(input.repeat ?? null),
    free: input.free ?? false,
    remindBefore: input.remindBefore ?? null,
    guests,
  };
  let row: NewEvent;
  if (isGoogle(target)) {
    const made = await client(target, ways).insert(
      target.calendar.externalId,
      toGoogle({ ...event, newCall: input.videoLink }),
      tell && guests.length ? "all" : "none",
    );
    row = { ...own(made, target), threadId };
  } else {
    const me = await findMailbox(db, userId);
    row = {
      ...event,
      calendarId: target.calendar.id,
      uid: `${crypto.randomUUID()}@hithere`,
      organizer: guests.length && me ? { name: me.name, address: me.address.toLowerCase() } : null,
      threadId,
    };
  }
  const [saved] = await saveEvents(db, [row]);
  if (!saved) throw new Error("The event was not saved.");
  if (threadId) await releaseOffers(db, userId, { threadId, ways });
  const mail = tell && !isGoogle(target) ? await tellGuests(db, userId, saved, "new") : null;
  return { id: saved.id, mail };
}

function own(event: GoogleEvent, target: Pick<Found, "calendar">): NewEvent {
  const row = fromGoogle(event, target.calendar);
  if (!row) throw new CalendarProblem("busy", "Google saved it, but gave no usable answer.");
  return row;
}

/** The event that was meant: a single one, a whole series, or one time of a series. */
async function locate(db: Db, userId: string, id: string, original: string) {
  const found = await findEvent(db, userId, id);
  if (!found) throw new CalendarProblem("gone", "That event no longer exists.");
  const series = found.event.original
    ? ((await eventsNamed(db, userId, found.event.uid, "")).find(
        (e) => e.event.calendarId === found.event.calendarId,
      )?.event ?? null)
    : found.event.rules.length
      ? found.event
      : null;
  const planned = found.event.original || original;
  return { ...found, series, planned: series ? planned : "" };
}
type Located = Awaited<ReturnType<typeof locate>>;

/** One time of a series as if it were an event of its own. */
function oneOf({ event, series, planned }: Located): EventRow {
  if (event.original || !series || !planned) return event;
  const at = new Date(planned.length === 10 ? `${planned}T00:00Z` : planned);
  const found = occurrences(series, at, new Date(at.getTime() + 1)).find(
    (o) => o.original === planned,
  );
  if (!found) throw new CalendarProblem("gone", "That time is no longer in the series.");
  return { ...series, startAt: found.startAt, endAt: found.endAt, original: planned, rules: [] };
}
const asRow = ({ id: _, until: __, ...row }: EventRow): NewEvent => row;

const personal = new Set(["free", "remindBefore"]);

export async function changeEvent(
  db: Db,
  userId: string,
  id: string,
  patch: Partial<EventInput>,
  { original = "", scope = "all", tell, ways }: Options & { original?: string; scope?: Scope },
): Promise<Changed> {
  const found = await locate(db, userId, id, original);
  if (!found.calendar.canWrite)
    throw new CalendarProblem("refused", "This calendar can only be read here.");
  if (!found.event.mine && Object.keys(patch).some((key) => !personal.has(key)))
    throw new CalendarProblem(
      "refused",
      "Only the organizer can change this. You can propose another time.",
    );
  const one = oneOf(found);
  const { series, planned } = found;
  const inSeries = Boolean(series && planned);
  const timed = patch.when
    ? timing(
        patch.when,
        patch.timeZone ?? (one.allDay ? (await getPreferences(db, userId)).timeZone : one.timeZone),
      )
    : null;
  const guests = patch.guests && guestsFor(patch.guests, one.guests);
  const moved = Boolean(
    timed &&
      (timed.startAt.getTime() !== one.startAt.getTime() ||
        timed.endAt.getTime() !== one.endAt.getTime() ||
        timed.allDay !== one.allDay),
  );
  const basics = {
    ...(patch.title !== undefined && { title: patch.title.trim() || "No title" }),
    ...(patch.description !== undefined && { description: patch.description }),
    ...(patch.place !== undefined && { place: patch.place }),
    ...(patch.free !== undefined && { free: patch.free }),
    ...(patch.remindBefore !== undefined && { remindBefore: patch.remindBefore }),
  };
  /** Who said yes to one time has not said yes to another. */
  const askAgain = (list: Guest[]) =>
    moved ? list.map((g) => (g.self ? g : { ...g, answer: "none" as const })) : list;

  if (inSeries && scope === "one") {
    const next = { ...one, ...basics, ...timed, guests: askAgain(guests ?? one.guests) };
    return finish(db, userId, found, next, {
      before: one,
      moved,
      tell,
      ways,
      newCall: patch.videoLink,
    });
  }

  const base = series ?? found.event;
  const cut = inSeries && scope === "after" ? splitAt(base, planned) : null;
  const rules = patch.repeat !== undefined ? rulesFor(patch.repeat) : (cut?.after ?? base.rules);
  if (cut && !cut.first) {
    // The old series ends just before, and a new one begins here.
    const created = await createEvent(
      db,
      userId,
      {
        title: basics.title ?? one.title,
        description: basics.description ?? one.description,
        place: basics.place ?? one.place,
        when:
          patch.when ??
          (one.allDay
            ? {
                allDay: true,
                day: one.startAt.toISOString().slice(0, 10),
                lastDay: new Date(one.endAt.getTime() - DAY).toISOString().slice(0, 10),
              }
            : { allDay: false, start: one.startAt, end: one.endAt }),
        timeZone: timed?.allDay === false ? timed.timeZone : one.timeZone,
        repeat: movedRule(one, timed, rules),
        guests: guests ?? one.guests.filter((g) => !g.self),
        free: basics.free ?? one.free,
        remindBefore: basics.remindBefore ?? one.remindBefore,
        videoLink: patch.videoLink ?? Boolean(isGoogle(found) && one.link),
      },
      { calendarId: found.calendar.id, threadId: one.threadId, tell, ways },
    );
    await endSeries(db, found, base, cut.before, planned, ways);
    return created;
  }

  let shape: Partial<EventRow> = { rules };
  if (timed) {
    const all = base.rules.length
      ? moveSeries({ ...base, rules }, one, { ...timed, rules: [] })
      : { ...timed, rules, moved: null };
    if (!all)
      throw new CalendarProblem(
        "refused",
        "This repeats on a certain day of the month. Choose again how it repeats, or change only this one.",
      );
    const { moved: shift, ...rest } = all;
    shape = patch.repeat !== undefined ? { ...rest, rules: rulesFor(patch.repeat) } : rest;
    if (shift && !isGoogle(found)) await shiftChanged(db, base, shift, timed.allDay);
  }
  if (patch.repeat !== undefined && !isGoogle(found)) await dropChanged(db, base);
  const next = { ...base, ...basics, ...shape, guests: askAgain(guests ?? base.guests) };
  return finish(db, userId, { ...found, event: base }, next, {
    before: base,
    moved: moved || patch.repeat !== undefined,
    tell,
    ways,
    newCall: patch.videoLink,
  });
}

/** The rule for the part of a series that goes on, on its new weekday when it was moved. */
function movedRule(one: EventRow, timed: Omit<Timing, "rules"> | null, rules: string[]) {
  if (!timed) return ruleOf(rules);
  const all = moveSeries({ ...one, rules }, one, { ...timed, rules: [] });
  if (!all)
    throw new CalendarProblem(
      "refused",
      "This repeats on a certain day of the month. Choose again how it repeats, or change only this one.",
    );
  return ruleOf(all.rules);
}

/** Saves the new version, at Google or here, and tells the guests when that was asked for. */
async function finish(
  db: Db,
  userId: string,
  found: Pick<Found, "event" | "calendar" | "source"> & { series?: EventRow | null },
  next: EventRow,
  {
    before,
    moved,
    tell,
    ways,
    newCall,
  }: { before: EventRow; moved: boolean; tell: boolean; ways?: Ways; newCall?: boolean },
): Promise<Changed> {
  if (isGoogle(found)) {
    const google = client(found, ways);
    const at = found.calendar.externalId;
    const externalId = found.event.original
      ? found.event.externalId
      : next.original
        ? (
            await google.instance(
              at,
              found.series?.externalId ?? found.event.externalId ?? "",
              next.original,
              next.timeZone,
            )
          ).id
        : found.event.externalId;
    const changed = <K extends keyof EventRow>(key: K) =>
      JSON.stringify(next[key]) !== JSON.stringify(before[key]) ? { [key]: next[key] } : {};
    const timeChanged = ["startAt", "endAt", "timeZone", "allDay"].some(
      (key) => Object.keys(changed(key as keyof EventRow)).length,
    );
    const body = toGoogle({
      ...changed("title"),
      ...changed("description"),
      ...changed("place"),
      ...changed("free"),
      ...changed("remindBefore"),
      ...changed("guests"),
      ...(!next.original && changed("rules")),
      ...(timeChanged && {
        allDay: next.allDay,
        startAt: next.startAt,
        endAt: next.endAt,
        timeZone: next.timeZone,
      }),
      newCall: newCall && !before.link,
    });
    const saved = await google.patch(
      at,
      externalId ?? "",
      { ...body, ...(newCall === false && before.link && { conferenceData: null }) },
      tell ? "all" : "none",
    );
    const [row] = await saveEvents(db, [
      { ...own(saved, found), uid: next.uid, threadId: next.threadId },
    ]);
    return { id: row?.id ?? found.event.id, mail: null };
  }
  const me = next.guests.length && !next.organizer ? await findMailbox(db, userId) : null;
  const [row] = await saveEvents(db, [
    {
      ...asRow(next),
      externalId: next.original ? null : next.externalId,
      organizer:
        next.organizer ?? (me ? { name: me.name, address: me.address.toLowerCase() } : null),
      sequence: before.sequence + (moved ? 1 : 0),
    },
  ]);
  if (!row) throw new Error("The event was not saved.");
  const had = new Set(before.guests.map((g) => g.address));
  const has = new Set(row.guests.map((g) => g.address));
  const left = before.guests.filter((g) => !has.has(g.address));
  let mail: OnItsWay | null = null;
  if (tell) {
    if (left.length) await tellGuests(db, userId, row, "cancelled", left);
    const fresh = row.guests.every((g) => !had.has(g.address));
    mail = await tellGuests(db, userId, row, fresh ? "new" : "changed");
  }
  return { id: row.id, mail };
}

const changedOnes = (row: EventRow) =>
  and(
    eq(calendarEvent.calendarId, row.calendarId),
    eq(calendarEvent.uid, row.uid),
    ne(calendarEvent.original, ""),
  );
const dropChanged = (db: Db, series: EventRow) =>
  db.delete(calendarEvent).where(changedOnes(series));

/** Times that were changed one by one keep their place in the series after all of it moved. */
async function shiftChanged(db: Db, series: EventRow, shift: (at: Date) => Date, allDay: boolean) {
  const rows = await db.select().from(calendarEvent).where(changedOnes(series));
  const keys = rows.map((row) => ({
    id: row.id,
    key: originalKey(
      shift(new Date(row.original.length === 10 ? `${row.original}T00:00Z` : row.original)),
      allDay,
    ),
  }));
  // In two steps, because the new name of one can be the old name of another.
  for (const { id } of keys)
    await db
      .update(calendarEvent)
      .set({ original: `moving ${id}` })
      .where(eq(calendarEvent.id, id));
  for (const { id, key } of keys)
    await db.update(calendarEvent).set({ original: key }).where(eq(calendarEvent.id, id));
}

/** Lets a series stop before one of its times. */
async function endSeries(
  db: Db,
  found: Pick<Found, "calendar" | "source">,
  series: EventRow,
  rules: string[],
  from: string,
  ways?: Ways,
) {
  if (isGoogle(found)) {
    const saved = await client(found, ways).patch(
      found.calendar.externalId,
      series.externalId ?? "",
      { recurrence: rules },
      "none",
    );
    await saveEvents(db, [{ ...own(saved, found), uid: series.uid }]);
  } else await saveEvents(db, [{ ...asRow(series), rules, sequence: series.sequence + 1 }]);
  await db.delete(calendarEvent).where(and(changedOnes(series), gte(calendarEvent.original, from)));
}

export async function deleteEvent(
  db: Db,
  userId: string,
  id: string,
  { original = "", scope = "all", tell, ways }: Options & { original?: string; scope?: Scope },
): Promise<{ mail: OnItsWay | null }> {
  const found = await locate(db, userId, id, original);
  if (!found.calendar.canWrite)
    throw new CalendarProblem("refused", "This calendar can only be read here.");
  const { series, planned } = found;
  const google = isGoogle(found) ? client(found, ways) : null;
  const at = found.calendar.externalId;
  const telling = tell && found.event.mine;
  if (series && planned && scope === "after") {
    const cut = splitAt(series, planned);
    if (cut && !cut.first) {
      await endSeries(db, found, series, cut.before, planned, ways);
      const rest = { ...series, rules: cut.before };
      return { mail: telling && !google ? await tellGuests(db, userId, rest, "changed") : null };
    }
  }
  if (series && planned && scope === "one") {
    const one = oneOf(found);
    if (google) {
      const { id } = found.event.original
        ? { id: found.event.externalId ?? "" }
        : await google.instance(at, series.externalId ?? "", planned, series.timeZone);
      await google.remove(at, id, telling ? "all" : "none");
    }
    const [row] = await saveEvents(db, [
      { ...asRow(one), status: "cancelled", rules: [], externalId: null },
    ]);
    return {
      mail: telling && !google && row ? await tellGuests(db, userId, row, "cancelled") : null,
    };
  }
  const whole = series ?? found.event;
  if (google) {
    try {
      await google.remove(at, whole.externalId ?? "", telling ? "all" : "none");
    } catch (error) {
      // Deleted there already is what was wanted.
      if (!(error instanceof CalendarProblem && error.kind === "gone")) throw error;
    }
  }
  await removeEvent(db, whole);
  return {
    mail:
      telling && !google
        ? await tellGuests(db, userId, { ...whole, sequence: whole.sequence + 1 }, "cancelled")
        : null,
  };
}

/** Says yes, no or maybe to something others planned, for one time or all of it. */
export async function answerEvent(
  db: Db,
  userId: string,
  id: string,
  {
    answer,
    note = "",
    original = "",
    scope = "all",
    mailboxId,
    threadId,
    quiet = false,
    ways,
  }: {
    answer: Exclude<EventAnswer, "none">;
    note?: string;
    original?: string;
    scope?: "one" | "all";
    mailboxId?: string;
    threadId?: string | null;
    /** The organizer hears about it in another way. */
    quiet?: boolean;
    ways?: Ways;
  },
): Promise<Changed> {
  const found = await locate(db, userId, id, original);
  const one = scope === "one" && found.series && found.planned ? oneOf(found) : null;
  const target = one ?? found.series ?? found.event;
  const box = await findMailbox(db, userId, mailboxId);
  const self = target.guests.find((g) => g.self);
  const me: Person = self ?? {
    name: box?.name ?? "",
    address: (box?.address ?? "").toLowerCase(),
  };
  const guests: Guest[] = [
    ...target.guests.filter((g) => g !== self && g.address !== me.address),
    { ...me, ...self, answer, self: true, ...(note && { note }) },
  ];
  if (isGoogle(found) && found.calendar.canWrite) {
    const google = client(found, ways);
    const at = found.calendar.externalId;
    const externalId =
      one && !found.event.original
        ? (await google.instance(at, found.series?.externalId ?? "", one.original, one.timeZone)).id
        : (target.externalId ?? "");
    // The newest list of guests, because saving a list replaces all of it.
    const now = await google.get(at, externalId);
    const others = (now.attendees ?? []).filter((a) => !a.self && a.email !== me.address);
    const saved = await google.patch(
      at,
      externalId,
      {
        attendees: [...others, attendee({ ...me, answer, ...(note && { note }) })],
      },
      quiet ? "none" : "all",
    );
    const [row] = await saveEvents(db, [{ ...own(saved, found), uid: target.uid }]);
    return { id: row?.id ?? id, mail: null };
  }
  const [row] = await saveEvents(db, [{ ...asRow(target), guests, answer }]);
  const mail = quiet
    ? null
    : await tellOrganizer(db, userId, {
        event: { ...target, rules: target.original ? [] : target.rules },
        me,
        answer,
        note,
        mailboxId: box?.id,
        threadId: threadId ?? null,
      });
  return { id: row?.id ?? id, mail };
}
