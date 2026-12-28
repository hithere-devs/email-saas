import { and, eq, notInArray, sql } from "drizzle-orm";
import { guardedFetch } from "guarded-fetch";
import type { Db } from "../../db";
import { calendar, calendarEvent } from "../../db/schema";
import { saveEvents } from "./events";
import { CalendarProblem } from "./google";
import { type ParsedCalendar, readCalendar } from "./ics";

/*
 * Calendars by address. Most programs can give a private one. It is only read, never changed.
 * The address comes from a person, so the request goes through the guard for private networks.
 */

const MAX_BYTES = 15 * 1024 * 1024;
export type Download = (
  url: string,
  etag: string | null,
) => Promise<{ text: string; etag: string | null } | "same">;

export const feedAddress = (text: string) => {
  const url = text.trim().replace(/^webcals?:\/\//i, "https://");
  return URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? url : null;
};

export const download: Download = async (url, etag) => {
  let response: Response;
  const parts: Uint8Array[] = [];
  try {
    response = await guardedFetch(url, {
      timeoutMs: 30_000,
      headers: {
        "User-Agent": "HithereMail/2.0",
        Accept: "text/calendar, */*;q=0.5",
        ...(etag && { "If-None-Match": etag }),
      },
    });
    if (response.status === 304) return "same";
    let size = 0;
    for await (const part of response.body ?? []) {
      size += part.length;
      if (size > MAX_BYTES)
        throw new CalendarProblem("refused", "That calendar is too large to read.");
      parts.push(part);
    }
  } catch (error) {
    if (error instanceof CalendarProblem) throw error;
    const code = (error as { code?: string }).code;
    throw new CalendarProblem(
      "refused",
      code === "hostname_unsafe" || code === "protocol_not_allowed"
        ? "That address is not on the public web, so it was not opened."
        : "The calendar could not be opened. Check the address.",
    );
  }
  if (!response.ok)
    throw new CalendarProblem(
      "refused",
      `The address answered with an error (${response.status}).`,
    );
  return { text: Buffer.concat(parts).toString("utf8"), etag: response.headers.get("etag") };
};

export function readFeed(text: string, zone: string): ParsedCalendar {
  const read = readCalendar(text, zone);
  if (!read)
    throw new CalendarProblem(
      "refused",
      "There is no calendar at that address. It should end in .ics.",
    );
  return read;
}

/** Replaces what is known of a feed by what it says now. */
export async function saveFeed(
  db: Db,
  target: typeof calendar.$inferSelect,
  read: ParsedCalendar,
  myAddresses: string[],
) {
  const saved = await saveEvents(
    db,
    read.events.map(({ stamp: _, sentBy: __, guests, organizer, ...event }) => {
      const mine = guests.find((g) => myAddresses.includes(g.address));
      return {
        ...event,
        organizer,
        calendarId: target.id,
        mine: false,
        guests: guests.map((g) => (g === mine ? { ...g, self: true } : g)),
        answer: mine && organizer?.address !== mine.address ? mine.answer : null,
      };
    }),
  );
  const ids = saved.map((row) => row.id);
  await db
    .delete(calendarEvent)
    .where(
      and(
        eq(calendarEvent.calendarId, target.id),
        ids.length ? notInArray(calendarEvent.id, ids) : sql`true`,
      ),
    );
  if (read.timeZone)
    await db.update(calendar).set({ timeZone: read.timeZone }).where(eq(calendar.id, target.id));
}
