import type { CalendarPart, EventAnswer, Guest, Person } from "../../db/schema";
import { DAY, fromWall, MINUTE, wallOf, zoneLike, zoneNamed } from "./time";

/*
 * The text format calendars exchange, RFC 5545. It comes from strangers, so everything is optional,
 * limited in size, and read without trusting it.
 */

export type ParsedEvent = {
  uid: string;
  /** For one time of a series: when it was planned. Empty for the whole event. */
  original: string;
  sequence: number;
  stamp: Date | null;
  status: "confirmed" | "tentative" | "cancelled";
  title: string;
  description: string;
  place: string;
  link: string | null;
  allDay: boolean;
  startAt: Date;
  endAt: Date;
  timeZone: string;
  rules: string[];
  organizer: Person | null;
  /** Someone who may write for the organizer, like an assistant. */
  sentBy: string | null;
  guests: Guest[];
  free: boolean;
};
export type ParsedCalendar = {
  method: string | null;
  name: string | null;
  timeZone: string | null;
  events: ParsedEvent[];
};

type Line = { name: string; params: Record<string, string>; value: string };
type Block = { name: string; lines: Line[]; blocks: Block[] };

const MAX_LINES = 400_000;
const MAX_EVENTS = 20_000;

function readLine(line: string): Line | null {
  // NAME;PARAM=value;PARAM="quoted: value":the value
  const match = line.match(/^([\w-]+)((?:;[\w-]+=(?:"[^"]*"|[^";:]*)(?:,(?:"[^"]*"|[^";:]*))*)*):/);
  if (!match) return null;
  const params: Record<string, string> = {};
  for (const [, key = "", value = ""] of (match[2] ?? "").matchAll(
    /;([\w-]+)=((?:"[^"]*"|[^";])*)/g,
  ))
    params[key.toUpperCase()] = value.replace(/^"|"$/g, "");
  return { name: (match[1] as string).toUpperCase(), params, value: line.slice(match[0].length) };
}

function readBlocks(text: string): Block {
  const root: Block = { name: "", lines: [], blocks: [] };
  const open = [root];
  // Long lines are folded: the rest continues after a line break and one space.
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n", MAX_LINES);
  for (const raw of lines) {
    const line = readLine(raw.trimEnd());
    if (!line) continue;
    const top = open.at(-1) as Block;
    if (line.name === "BEGIN") {
      const block = { name: line.value.trim().toUpperCase(), lines: [], blocks: [] };
      top.blocks.push(block);
      open.push(block);
    } else if (line.name === "END") {
      if (open.length > 1) open.pop();
    } else top.lines.push(line);
  }
  return root;
}

const unescape = (value: string) =>
  value
    .replace(/\\([\\;,nN])/g, (_, c: string) => (/n/i.test(c) ? "\n" : c))
    .replaceAll("\u0000", "")
    .trim();
const person = (line: Line): Person => ({
  address: line.value
    .replace(/^mailto:/i, "")
    .trim()
    .toLowerCase()
    .slice(0, 320),
  name: unescape(line.params.CN ?? "").slice(0, 200),
});
const answers: Record<string, EventAnswer> = {
  ACCEPTED: "yes",
  DECLINED: "no",
  TENTATIVE: "maybe",
};
const inIcs: Record<EventAnswer, string> = {
  yes: "ACCEPTED",
  no: "DECLINED",
  maybe: "TENTATIVE",
  none: "NEEDS-ACTION",
};

export type Zones = (name: string | undefined) => string;

/** "20270104T090000", "20270104T090000Z" or "20270104". Null when it is none of these. */
export function readTime(value: string, zone: string): { at: Date; allDay: boolean } | null {
  const [, y, mo, d, h, mi, s, utc] =
    value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/) ?? [];
  if (!y) return null;
  const wall = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h ?? 0),
    Number(mi ?? 0),
    Number(s ?? 0),
  );
  if (Number.isNaN(wall)) return null;
  return { at: h && !utc ? fromWall(wall, zone) : new Date(wall), allDay: !h };
}

/** "P1DT2H30M" in milliseconds. */
export function readDuration(value: string) {
  const [, sign, w, d, h, m, s] =
    value.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/) ??
    [];
  const n = (part?: string) => Number(part ?? 0);
  const total = n(w) * 7 * DAY + n(d) * DAY + n(h) * 60 * MINUTE + n(m) * MINUTE + n(s) * 1000;
  return sign === "-" ? -total : total;
}

/** The names a file uses for time zones, matched to the ones this app knows. */
function zonesOf(root: Block, fallback: string): Zones {
  const known = new Map<string, string>();
  for (const block of root.blocks.flatMap((b) => [b, ...b.blocks])) {
    if (block.name !== "VTIMEZONE") continue;
    const id = block.lines.find((l) => l.name === "TZID")?.value ?? "";
    const place = block.lines.find((l) => l.name === "X-LIC-LOCATION")?.value ?? "";
    const offsets = block.blocks.flatMap((part) => {
      const [, sign, h, m] =
        part.lines
          .find((l) => l.name === "TZOFFSETTO")
          ?.value.trim()
          .match(/^([+-])(\d{2})(\d{2})/) ?? [];
      return h ? (sign === "-" ? -1 : 1) * (Number(h) * 60 + Number(m)) : [];
    });
    known.set(id, zoneNamed(id) ?? zoneNamed(place) ?? zoneLike(offsets) ?? fallback);
  }
  return (name) => (name ? (known.get(name) ?? zoneNamed(name) ?? fallback) : fallback);
}

/** A link to a video call, from the fields programs use for it or from the text. */
export function callLink(block: { place: string; description: string; extra?: string }) {
  const known =
    /https:\/\/(?:meet\.google\.com|[\w.-]*zoom\.(?:us|com)|teams\.(?:microsoft|live)\.com|[\w.-]*webex\.com|whereby\.com|meet\.jit\.si|[\w.-]*chime\.aws)\/[^\s<>"')\\]+/i;
  const direct = block.extra?.trim();
  if (direct && /^https:\/\/[^\s<>"]+$/.test(direct)) return direct.slice(0, 1000);
  return `${block.place}\n${block.description}`.match(known)?.[0]?.slice(0, 1000) ?? null;
}

function readEvent(block: Block, zones: Zones): ParsedEvent | null {
  const line = (name: string) => block.lines.find((l) => l.name === name);
  const text = (name: string, max: number) => unescape(line(name)?.value ?? "").slice(0, max);
  const time = (l: Line | undefined) => l && readTime(l.value, zones(l.params.TZID));
  const uid = text("UID", 1000);
  const start = time(line("DTSTART"));
  if (!uid || !start) return null;
  const { allDay } = start;
  const end = time(line("DTEND"));
  const lasts = line("DURATION");
  const endAt = end
    ? end.at
    : new Date(
        start.at.getTime() + (lasts ? readDuration(lasts.value) : allDay ? DAY : 30 * MINUTE),
      );
  const zoneName = line("DTSTART")?.params.TZID;
  const planned = line("RECURRENCE-ID");
  const original = time(planned);
  const organizer = line("ORGANIZER");
  const guests = new Map<string, Guest>();
  for (const l of block.lines.filter((l) => l.name === "ATTENDEE").slice(0, 500)) {
    if (/^(ROOM|RESOURCE)$/i.test(l.params.CUTYPE ?? "")) continue;
    const who = person(l);
    if (!who.address.includes("@")) continue;
    guests.set(who.address, {
      ...who,
      answer: answers[(l.params.PARTSTAT ?? "").toUpperCase()] ?? "none",
      ...(/^OPT-PARTICIPANT$/i.test(l.params.ROLE ?? "") && { optional: true }),
    });
  }
  const place = text("LOCATION", 500);
  const description = text("DESCRIPTION", 8000);
  const status = text("STATUS", 20).toUpperCase();
  const busy = text("X-MICROSOFT-CDO-BUSYSTATUS", 20).toUpperCase();
  return {
    uid,
    original: original ? originalKey(original.at, original.allDay) : "",
    sequence: Math.max(0, Math.trunc(Number(line("SEQUENCE")?.value)) || 0),
    stamp: time(line("DTSTAMP"))?.at ?? null,
    status:
      status === "CANCELLED" ? "cancelled" : status === "TENTATIVE" ? "tentative" : "confirmed",
    title: text("SUMMARY", 500) || "No title",
    description,
    place: /^https?:\/\//.test(place) && callLink({ place, description: "" }) ? "" : place,
    link: callLink({
      place,
      description,
      extra:
        line("X-GOOGLE-CONFERENCE")?.value ??
        line("X-MICROSOFT-SKYPETEAMSMEETINGURL")?.value ??
        line("CONFERENCE")?.value,
    }),
    allDay,
    startAt: start.at,
    endAt: endAt > start.at ? endAt : new Date(start.at.getTime() + (allDay ? DAY : 0)),
    timeZone: allDay ? "UTC" : /Z$/.test(line("DTSTART")?.value ?? "") ? "UTC" : zones(zoneName),
    rules: block.lines
      .filter((l) => ["RRULE", "RDATE", "EXDATE"].includes(l.name))
      .slice(0, 200)
      .map((l) => {
        // Kept with the name of a zone that is known here, not the one in this file.
        const zone = l.params.TZID && zones(l.params.TZID);
        const kind = l.params.VALUE ? `;VALUE=${l.params.VALUE}` : "";
        return `${l.name}${zone ? `;TZID=${zone}` : ""}${kind}:${l.value.trim()}`;
      }),
    organizer: organizer ? person(organizer) : null,
    sentBy: organizer?.params["SENT-BY"]?.replace(/^mailto:/i, "").toLowerCase() ?? null,
    guests: [...guests.values()],
    free: text("TRANSP", 20).toUpperCase() === "TRANSPARENT" || busy === "FREE",
  };
}

/** How one time of a series is named: the moment, or the day for whole days. */
export const originalKey = (at: Date, allDay: boolean) =>
  allDay ? at.toISOString().slice(0, 10) : at.toISOString();

/** Reads a calendar file or the calendar part of an email. `zone` is for times that name none. */
export function readCalendar(text: string, zone = "UTC"): ParsedCalendar | null {
  const root = readBlocks(text);
  const file = root.blocks.find((b) => b.name === "VCALENDAR");
  if (!file) return null;
  const value = (name: string) => file.lines.find((l) => l.name === name)?.value.trim() || null;
  const own = zoneNamed(value("X-WR-TIMEZONE") ?? "");
  const zones = zonesOf(root, own ?? zone);
  const events = file.blocks
    .filter((b) => b.name === "VEVENT")
    .slice(0, MAX_EVENTS)
    .flatMap((b) => readEvent(b, zones) ?? []);
  const name = value("X-WR-CALNAME");
  return {
    method: value("METHOD")?.toUpperCase() ?? null,
    name: name && unescape(name).slice(0, 100),
    timeZone: own,
    events,
  };
}

/* Writing. */

const escape = (value: string) =>
  value
    .replace(/[\\;,]/g, (c) => `\\${c}`)
    .replace(/\r?\n/g, "\\n")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: nothing may start a new line
    .replace(/[\u0000-\u001f]/g, "");
// biome-ignore lint/suspicious/noControlCharactersInRegex: nothing may start a new line
const quoted = (value: string) => `"${value.replace(/["\u0000-\u001f]/g, "")}"`;
const digits = (iso: string) => iso.replace(/[-:]/g, "").slice(0, 15);
export const utcTime = (at: Date) => `${digits(at.toISOString())}Z`;
export const wallTime = (at: Date, zone: string) =>
  digits(new Date(wallOf(at, zone)).toISOString());
export const dateOnly = (at: Date) => at.toISOString().slice(0, 10).replaceAll("-", "");

function timeLine(name: string, at: Date, allDay: boolean, zone: string) {
  if (allDay) return `${name};VALUE=DATE:${dateOnly(at)}`;
  return zone === "UTC"
    ? `${name}:${utcTime(at)}`
    : `${name};TZID=${zone}:${wallTime(at, zone)}`;
}

/** Bytes, not letters, and never in the middle of one. */
function fold(line: string) {
  const parts: string[] = [];
  let part = "";
  let size = 0;
  for (const letter of line) {
    const bytes = Buffer.byteLength(letter);
    if (size + bytes > 74) {
      parts.push(part);
      part = " ";
      size = 1;
    }
    part += letter;
    size += bytes;
  }
  return [...parts, part].join("\r\n");
}

/** The rules of a time zone around this year, for programs that do not know its name. */
function zoneBlock(zone: string, around: Date): string[] {
  const year = around.getUTCFullYear();
  const offset = (at: number) => Math.round((wallOf(new Date(at), zone) - at) / MINUTE);
  const write = (minutes: number) =>
    `${minutes < 0 ? "-" : "+"}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0")}${String(Math.abs(minutes) % 60).padStart(2, "0")}`;
  const lines = ["BEGIN:VTIMEZONE", `TZID:${zone}`];
  const from = Date.UTC(year - 1, 0, 1);
  const to = Date.UTC(year + 6, 0, 1);
  const base = offset(from);
  const add = (at: number, before: number, now: number, summer: boolean) =>
    lines.push(
      `BEGIN:${summer ? "DAYLIGHT" : "STANDARD"}`,
      `DTSTART:${digits(new Date(at + before * MINUTE).toISOString())}`,
      `TZOFFSETFROM:${write(before)}`,
      `TZOFFSETTO:${write(now)}`,
      `END:${summer ? "DAYLIGHT" : "STANDARD"}`,
    );
  add(from, base, base, false);
  let last = base;
  for (let at = from; at < to; at += DAY) {
    const next = offset(at + DAY);
    if (next === last) continue;
    // The clocks changed on this day. Find the minute.
    let low = at;
    let high = at + DAY;
    while (high - low > MINUTE) {
      const middle = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE;
      if (offset(middle) === last) low = middle;
      else high = middle;
    }
    add(high, last, next, next > last);
    last = next;
  }
  return [...lines, "END:VTIMEZONE"];
}

export type WrittenEvent = Pick<
  ParsedEvent,
  | "uid"
  | "original"
  | "sequence"
  | "title"
  | "description"
  | "place"
  | "link"
  | "allDay"
  | "startAt"
  | "endAt"
  | "timeZone"
  | "rules"
  | "organizer"
  | "guests"
> & { comment?: string; status?: ParsedEvent["status"] };

export function writeCalendar(
  method: CalendarPart["method"],
  event: WrittenEvent,
  now = new Date(),
): CalendarPart {
  const { allDay, timeZone: zone } = event;
  const lines = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Hithere Mail//EN",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `METHOD:${method}`,
    ...(allDay || zone === "UTC" ? [] : zoneBlock(zone, event.startAt)),
    "BEGIN:VEVENT",
    `UID:${escape(event.uid)}`,
    `DTSTAMP:${utcTime(now)}`,
    `SEQUENCE:${event.sequence}`,
    timeLine("DTSTART", event.startAt, allDay, zone),
    timeLine("DTEND", event.endAt, allDay, zone),
    ...event.rules,
    ...(event.original
      ? [
          allDay || event.original.length === 10
            ? `RECURRENCE-ID;VALUE=DATE:${event.original.slice(0, 10).replaceAll("-", "")}`
            : timeLine("RECURRENCE-ID", new Date(event.original), false, zone),
        ]
      : []),
    `SUMMARY:${escape(event.title)}`,
    ...(event.description ? [`DESCRIPTION:${escape(event.description)}`] : []),
    ...(event.place || event.link ? [`LOCATION:${escape(event.place || event.link || "")}`] : []),
    ...(event.comment ? [`COMMENT:${escape(event.comment)}`] : []),
    ...(event.organizer
      ? [
          `ORGANIZER;CN=${quoted(event.organizer.name || event.organizer.address)}:mailto:${escape(event.organizer.address)}`,
        ]
      : []),
    ...event.guests.map(
      (g) =>
        `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=${g.optional ? "OPT" : "REQ"}-PARTICIPANT;PARTSTAT=${inIcs[g.answer]}${method === "REQUEST" ? ";RSVP=TRUE" : ""};CN=${quoted(g.name || g.address)}:mailto:${escape(g.address)}`,
    ),
    `STATUS:${method === "CANCEL" ? "CANCELLED" : event.status === "tentative" ? "TENTATIVE" : "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return { method, ics: `${lines.map(fold).join("\r\n")}\r\n` };
}
