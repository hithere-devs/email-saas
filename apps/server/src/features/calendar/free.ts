import { and, desc, eq, gt, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  calendar,
  calendarEvent,
  calendarOffer,
  calendarSource,
  message,
  type OfferedTime,
  outgoing,
} from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import { type FeatureSettings, getFeature, usersWith } from "../settings";
import { calendarForNew, type Happening, happenings, saveEvents } from "./events";
import { fromGoogle, googleFor, toGoogle } from "./google";
import type { Ways } from "./sources";
import { addDays, DAY, dayOf, MINUTE, onDay, wallOf, weekday } from "./time";
import { clockText, dayText, slotText } from "./words";

/*
 * When the person has time. Worked out in code from their calendars and their own rules, never by a
 * model, because models are poor at this and a wrong answer costs a meeting.
 */

type Settings = FeatureSettings<"calendar">;
export type Slot = { start: Date; end: Date };
export type FreeDay = { day: string; slots: Slot[]; ranges: Slot[] };
export type Limits = {
  length?: number;
  /** Days to look at, as YYYY-MM-DD on the person's calendar. */
  fromDay?: string;
  toDay?: string;
  /** Minutes after midnight, for "only in the morning". */
  earliest?: number;
  latest?: number;
  /** 0 is Sunday. */
  weekdays?: number[];
  /** When others cannot. */
  not?: Slot[];
};

/** Whether something on the calendar takes up time. */
export const takesTime = (h: Happening, settings: Pick<Settings, "tentativeBusy">) =>
  !h.free &&
  (h.held ||
    settings.tentativeBusy ||
    (h.status !== "tentative" && h.answer !== "maybe" && h.answer !== "none"));

/** The free time in a number of days, by the person's own rules. */
export function findFree(
  busy: Happening[],
  settings: Settings,
  zone: string,
  now: Date,
  limits: Limits = {},
): FreeDay[] {
  const { hours, before, after, notice, ahead, step, perDay } = settings;
  const length = limits.length ?? settings.length;
  const today = dayOf(now, zone);
  const first = limits.fromDay && limits.fromDay > today ? limits.fromDay : today;
  const last = limits.toDay ?? addDays(today, ahead);
  const soonest = now.getTime() + notice * 60 * MINUTE;
  const taken = [
    ...busy.filter((h) => takesTime(h, settings)),
    ...(limits.not ?? []).map((slot) => ({ ...slot, allDay: true })),
  ];
  const found: FreeDay[] = [];
  for (let day = first; day <= last && found.length < 92; day = addDays(day, 1)) {
    const open = hours[weekday(day)];
    if (!open?.on || (limits.weekdays?.length && !limits.weekdays.includes(weekday(day)))) continue;
    const meetings = taken.filter((h) => !h.allDay && dayOf(h.start, zone) === day).length;
    if (perDay && meetings >= perDay) continue;
    const from = Math.max(open.from, limits.earliest ?? 0);
    const to = Math.min(open.to, limits.latest ?? 1440);
    const slots: Slot[] = [];
    for (let at = Math.ceil(from / step) * step; at + length <= to; at += step) {
      const start = onDay(day, at, zone);
      const end = new Date(start.getTime() + length * MINUTE);
      if (start.getTime() < soonest) continue;
      const early = start.getTime() - before * MINUTE;
      const late = end.getTime() + after * MINUTE;
      if (taken.some((h) => h.start.getTime() < late && h.end.getTime() > early)) continue;
      // The hour that comes twice in autumn would otherwise be offered twice.
      if (slots.at(-1)?.start.getTime() !== start.getTime()) slots.push({ start, end });
    }
    if (!slots.length) continue;
    const ranges: Slot[] = [];
    for (const slot of slots) {
      const open = ranges.at(-1);
      if (open && slot.start.getTime() <= open.end.getTime()) open.end = slot.end;
      else ranges.push({ ...slot });
    }
    found.push({ day, slots, ranges });
  }
  return found;
}

/** A few good ones: spread over days, some in the morning and some in the afternoon. */
export function suggest(
  days: FreeDay[],
  settings: Pick<Settings, "offer" | "offerPerDay">,
  zone: string,
) {
  const wanted = [10, 14, 11, 15, 9, 16].map((hour) => hour * 60);
  const picked: Slot[] = [];
  const minutes = (slot: Slot) => {
    const wall = wallOf(slot.start, zone);
    return (wall - Math.floor(wall / DAY) * DAY) / MINUTE;
  };
  // First as many a day as they want, and only when days run out more.
  for (let most = settings.offerPerDay; most <= 8 && picked.length < settings.offer; most++) {
    for (const { slots } of days) {
      let today = picked.filter((p) => slots.some((s) => s.start.getTime() === p.start.getTime()));
      while (today.length < most && picked.length < settings.offer) {
        const target = wanted[picked.length % wanted.length] as number;
        const left = slots.filter((s) =>
          today.every(
            (p) => s.end <= p.start || s.start.getTime() >= p.end.getTime() + 60 * MINUTE,
          ),
        );
        const best = left.sort(
          (a, b) => Math.abs(minutes(a) - target) - Math.abs(minutes(b) - target),
        )[0];
        if (!best) break;
        picked.push(best);
        today = [...today, best];
      }
    }
  }
  return picked.sort((a, b) => a.start.getTime() - b.start.getTime());
}

async function busyBetween(db: Db, userId: string, zone: string, from: Date, to: Date) {
  return happenings(db, userId, { from, to, zone, only: "busy" });
}

/** Free time as it is right now, with the ones that are good to offer. */
export async function freeTimes(db: Db, userId: string, limits: Limits = {}, now = new Date()) {
  const [{ settings }, { timeZone: zone }] = await Promise.all([
    getFeature(db, userId, "calendar"),
    getPreferences(db, userId),
  ]);
  const last = limits.toDay ?? addDays(dayOf(now, zone), settings.ahead);
  const busy = await busyBetween(db, userId, zone, now, new Date(Date.parse(last) + 2 * DAY));
  const days = findFree(busy, settings, zone, now, limits);
  return { zone, settings, days, suggested: suggest(days, settings, zone) };
}

export const hasCalendar = async (db: Db, userId: string) =>
  Boolean(
    (
      await db
        .select({ id: calendar.id })
        .from(calendar)
        .where(eq(calendar.userId, userId))
        .limit(1)
    ).length,
  );

/* Offers: which times were written to whom, to check them again and to keep them free. */

export async function rememberOffer(
  db: Db,
  userId: string,
  offer: { threadId?: string | null; draftId?: string | null; times: OfferedTime[] },
) {
  if (!offer.times.length) return;
  await db.insert(calendarOffer).values({ userId, ...offer });
}

const RECENT = 30 * DAY;
/** Times written in this text that were free then and are taken now. */
export async function takenTimes(
  db: Db,
  userId: string,
  { threadId, draftId, text }: { threadId?: string; draftId?: string; text: string },
  now = new Date(),
) {
  const where = [
    threadId ? eq(calendarOffer.threadId, threadId) : undefined,
    draftId ? eq(calendarOffer.draftId, draftId) : undefined,
  ].filter((w) => w !== undefined);
  if (!where.length) return [];
  const offers = await db
    .select()
    .from(calendarOffer)
    .where(
      and(
        eq(calendarOffer.userId, userId),
        gt(calendarOffer.createdAt, new Date(now.getTime() - RECENT)),
        or(...where),
      ),
    )
    .orderBy(desc(calendarOffer.createdAt))
    .limit(20);
  const ids = new Set(offers.map((o) => o.id));
  const written = new Map(
    offers.flatMap((o) => o.times).flatMap((t) => (text.includes(t.text) ? [[t.text, t]] : [])),
  );
  if (!written.size) return [];
  const { settings } = await getFeature(db, userId, "calendar");
  const { timeZone } = await getPreferences(db, userId);
  const times = [...written.values()].map((t) => ({
    text: t.text,
    start: new Date(t.start),
    end: new Date(t.end),
  }));
  const from = new Date(Math.min(...times.map((t) => t.start.getTime())));
  const to = new Date(Math.max(...times.map((t) => t.end.getTime())));
  const held = await db
    .select({ id: calendarEvent.id })
    .from(calendarEvent)
    .where(and(isNotNull(calendarEvent.offerId), inArray(calendarEvent.offerId, [...ids, ""])));
  const own = new Set(held.map((h) => h.id));
  const busy = (await busyBetween(db, userId, timeZone, from, to)).filter(
    (h) => !own.has(h.id) && takesTime(h, settings),
  );
  return times
    .filter((t) => t.start < now || busy.some((h) => h.start < t.end && h.end > t.start))
    .map((t) => t.text);
}

/** Keeps offered times free on the calendar, once the mail with them has really left. */
export async function holdOffers(db: Db, ways: Ways = {}, now = new Date()) {
  for (const { userId, settings } of await usersWith(db, "calendar")) {
    if (!settings.hold) continue;
    const open = await db
      .select()
      .from(calendarOffer)
      .where(
        and(
          eq(calendarOffer.userId, userId),
          eq(calendarOffer.state, "open"),
          gt(calendarOffer.createdAt, new Date(now.getTime() - 14 * DAY)),
        ),
      )
      .orderBy(calendarOffer.createdAt)
      .limit(50);
    for (const offer of open) {
      const [mail] = await db
        .select({ threadId: outgoing.threadId, to: outgoing.to })
        .from(outgoing)
        .where(
          and(
            eq(outgoing.status, "sent"),
            gt(outgoing.updatedAt, offer.createdAt),
            offer.draftId
              ? eq(outgoing.id, offer.draftId)
              : eq(outgoing.threadId, offer.threadId ?? ""),
          ),
        )
        .orderBy(desc(outgoing.updatedAt))
        .limit(1);
      if (!mail?.threadId) continue;
      const [sent] = await db
        .select({ text: message.text })
        .from(message)
        .where(and(eq(message.threadId, mail.threadId), eq(message.outgoing, true)))
        .orderBy(desc(message.sentAt))
        .limit(1);
      const times = offer.times.filter(
        (t) => sent?.text.includes(t.text) && new Date(t.start) > now,
      );
      // Claimed first, so two workers do not hold the same time twice.
      const [mine] = await db
        .update(calendarOffer)
        .set({ state: times.length ? "held" : "done", threadId: mail.threadId })
        .where(and(eq(calendarOffer.id, offer.id), eq(calendarOffer.state, "open")))
        .returning({ id: calendarOffer.id });
      if (!mine || !times.length) continue;
      const target = await calendarForNew(db, userId, settings.newIn);
      if (!target) continue;
      const { timeZone } = await getPreferences(db, userId);
      const who = mail.to[0]?.name || mail.to[0]?.address || "someone";
      const heldUntil = new Date(now.getTime() + settings.holdDays * DAY);
      for (const time of times) {
        const event = {
          title: `Held: ${who}`,
          description: "Offered in an email. It goes away by itself when another time is picked.",
          startAt: new Date(time.start),
          endAt: new Date(time.end),
          allDay: false,
          timeZone,
          status: "tentative" as const,
        };
        const made =
          target.source.kind === "google"
            ? fromGoogle(
                await (ways.connect ?? googleFor)(target.source).insert(
                  target.calendar.externalId,
                  toGoogle(event),
                  "none",
                ),
                target.calendar,
              )
            : { ...event, calendarId: target.calendar.id, uid: `${crypto.randomUUID()}@hithere` };
        if (made)
          await saveEvents(db, [
            { ...made, offerId: offer.id, heldUntil, threadId: mail.threadId },
          ]);
      }
    }
  }
}

/** Gives held times back: when their time is up, or when the meeting in that conversation is set. */
export async function releaseOffers(
  db: Db,
  userId: string,
  {
    threadId,
    offerId,
    ways = {},
    now = new Date(),
  }: { threadId?: string; offerId?: string; ways?: Ways; now?: Date } = {},
) {
  const held = await db
    .select({ event: calendarEvent, calendar, source: calendarSource })
    .from(calendarEvent)
    .innerJoin(calendar, eq(calendar.id, calendarEvent.calendarId))
    .innerJoin(calendarSource, eq(calendarSource.id, calendar.sourceId))
    .where(
      and(
        isNotNull(calendarEvent.heldUntil),
        eq(calendar.userId, userId),
        offerId
          ? eq(calendarEvent.offerId, offerId)
          : threadId
            ? eq(calendarEvent.threadId, threadId)
            : or(lt(calendarEvent.heldUntil, now), lt(calendarEvent.endAt, now)),
      ),
    )
    .limit(100);
  for (const { event, calendar: target, source } of held) {
    if (source.kind === "google" && event.externalId)
      await (ways.connect ?? googleFor)(source)
        .remove(target.externalId, event.externalId, "none")
        .catch((error: { kind?: string }) => {
          if (error.kind !== "gone") throw error;
        });
    await db.delete(calendarEvent).where(eq(calendarEvent.id, event.id));
  }
  const ids = [...new Set(held.flatMap(({ event }) => event.offerId ?? []))];
  if (ids.length)
    await db.update(calendarOffer).set({ state: "done" }).where(inArray(calendarOffer.id, ids));
  return held.length;
}

/* For the model that prepares answers. */

export type FreeNote = { text: string; times: OfferedTime[] };

/**
 * What a model may say about the person's time, or null when there is nothing to add. The times to
 * offer are written out, so it only has to copy them.
 */
export async function freeNote(db: Db, userId: string, now = new Date()): Promise<FreeNote | null> {
  const { on, settings } = await getFeature(db, userId, "calendar");
  if (!on || !settings.autopilot || !(await hasCalendar(db, userId))) return null;
  const { zone, days, suggested } = await freeTimes(db, userId, {}, now);
  const times = suggested.map(({ start, end }) => ({
    start: start.toISOString(),
    end: end.toISOString(),
    text: slotText(start, zone, settings, now),
  }));
  const clock = (at: Date) => clockText(at, zone, settings.clock);
  const open = days
    .slice(0, 10)
    .map(
      (d) =>
        `- ${dayText(d.ranges[0]?.start ?? now, zone, now)}: ${d.ranges.map((r) => `${clock(r.start)} to ${clock(r.end)}`).join(", ")}`,
    );
  return {
    times,
    text: [
      `The user's calendar. Use it only when the latest email asks for a time to meet or call, or proposes one, or when the user wants to offer times. In every other case never mention it.`,
      times.length
        ? `When they ask for times, offer these and write each one exactly like this:\n${times.map((t) => `- ${t.text}`).join("\n")}`
        : `There is no free time in the next ${settings.ahead} days. When they ask for times, say so and leave a gap like [time] for the user.`,
      open.length &&
        `When they propose a time, compare it with the free hours of the user below. Free means the whole meeting fits. Otherwise say that it does not work and offer the times above.\n${open.join("\n")}`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

/** Notes which of the times a model really used, so they are checked again before sending. */
export const usedTimes = (note: FreeNote, texts: string[]) =>
  note.times.filter((t) => texts.some((text) => text.includes(t.text)));

export const forgetOldOffers = (db: Db, now = new Date()) =>
  db
    .delete(calendarOffer)
    .where(
      and(
        lt(calendarOffer.createdAt, new Date(now.getTime() - 60 * DAY)),
        sql`${calendarOffer.state} <> 'held'`,
      ),
    );
