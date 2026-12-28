import type { AppRouter } from "@hithere/server/router";
import type { inferRouterOutputs } from "@trpc/server";
import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  format,
  isSameDay,
  isSameMonth,
  isSameYear,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";

type Outputs = inferRouterOutputs<AppRouter>["calendar"];
export type Happening = Outputs["events"][number];
export type EventDetails = Outputs["event"];
export type Invitation = NonNullable<Outputs["invitation"]>;
export type Sources = Outputs["sources"];
export type Clock = "12" | "24";
export type ViewName = "day" | "week" | "list";

export const clockTime = (date: Date, clock: Clock) =>
  clock === "24" ? format(date, "HH:mm") : format(date, date.getMinutes() ? "h:mmaaa" : "haaa");
/** "9 to 10:30am" is easier to read than "9am to 10:30am". */
export function timeRange(start: Date, end: Date, clock: Clock) {
  const from = clockTime(start, clock);
  const to = clockTime(end, clock);
  const same = clock === "12" && isSameDay(start, end) && format(start, "a") === format(end, "a");
  return `${same ? from.replace(/[ap]m$/, "") : from} to ${to}`;
}
export const dayKey = (date: Date) => format(date, "yyyy-MM-dd");
/** Days are names of days, and never moments: noon keeps them out of trouble with time zones. */
export const fromKey = (day: string) => new Date(`${day}T12:00`);

export const fullDay = (date: Date, now = new Date()) =>
  format(date, isSameYear(date, now) ? "EEEE d MMMM" : "EEEE d MMMM yyyy");
export const dayTitle = (date: Date, now = new Date()) => {
  const days = differenceInCalendarDays(date, now);
  return days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : fullDay(date);
};

type Whole = Pick<Happening, "allDay" | "start" | "end" | "day" | "lastDay">;
/** When something is, in one line: "Tuesday 5 January, 9 to 10:30am". */
export function whenLine(event: Whole, clock: Clock) {
  if (event.allDay && event.day) {
    const first = fromKey(event.day);
    const last = fromKey(event.lastDay ?? event.day);
    return isSameDay(first, last)
      ? `${fullDay(first)}, all day`
      : `${fullDay(first)} to ${fullDay(last)}`;
  }
  if (isSameDay(event.start, event.end) || event.end.getTime() - event.start.getTime() < 43_200_000)
    return `${fullDay(event.start)}, ${timeRange(event.start, event.end, clock)}`;
  return `${fullDay(event.start)} ${clockTime(event.start, clock)} to ${fullDay(event.end)} ${clockTime(event.end, clock)}`;
}

/** The days on screen, first to last. A list goes on for four weeks. */
export function daysShown(view: ViewName, date: Date, weekStart: 0 | 1 | 6) {
  if (view === "day") return [startOfDay(date)];
  const first = view === "week" ? startOfWeek(date, { weekStartsOn: weekStart }) : startOfDay(date);
  return Array.from({ length: view === "week" ? 7 : 28 }, (_, i) => addDays(first, i));
}
export const stepFrom = (view: ViewName, date: Date, by: 1 | -1) =>
  addDays(date, by * (view === "day" ? 1 : view === "week" ? 7 : 28));

/** "January 2027", or both months when a week lies in two. */
export function periodTitle(view: ViewName, days: Date[], now = new Date()) {
  const first = days[0] ?? now;
  const last = days.at(-1) ?? first;
  if (view === "day") return dayTitle(first, now);
  if (isSameMonth(first, last)) return format(first, "MMMM yyyy");
  return `${format(first, isSameYear(first, last) ? "MMM" : "MMM yyyy")} to ${format(last, "MMM yyyy")}`;
}

/** Six rows of a month, for the small calendar. */
export function monthDays(month: Date, weekStart: 0 | 1 | 6) {
  const first = startOfWeek(startOfMonth(month), { weekStartsOn: weekStart });
  const rows = Math.ceil(
    (differenceInCalendarDays(startOfMonth(addMonths(month, 1)), first) || 1) / 7,
  );
  return Array.from({ length: rows * 7 }, (_, i) => addDays(first, i));
}

export const onDay = (event: Happening, day: Date) => {
  if (event.allDay && event.day) {
    const key = dayKey(day);
    return event.day <= key && key <= (event.lastDay ?? event.day);
  }
  const next = addDays(startOfDay(day), 1);
  return event.start < next && (event.end > startOfDay(day) || event.start >= startOfDay(day));
};

export type Placed = { event: Happening; top: number; height: number; column: number; of: number };
const SHORTEST = 24;
/**
 * Places the events of one day next to each other where they overlap. In minutes from midnight.
 * Minutes are counted on the clock, so the day the clocks change still has its hours in place.
 */
export function placeOnDay(events: Happening[], day: Date): Placed[] {
  const from = startOfDay(day);
  const minutes = (at: Date) =>
    at <= from ? 0 : isSameDay(at, day) ? at.getHours() * 60 + at.getMinutes() : 1440;
  const blocks = events
    .filter((e) => !e.allDay && onDay(e, day))
    .map((event) => {
      const top = Math.min(minutes(event.start), 1440 - SHORTEST);
      return { event, top, end: Math.max(minutes(event.end), top + SHORTEST) };
    })
    .sort((a, b) => a.top - b.top || b.end - a.end);
  const placed: Placed[] = [];
  let group: { block: (typeof blocks)[number]; column: number }[] = [];
  let until = 0;
  const close = () => {
    const of = Math.max(0, ...group.map((g) => g.column)) + 1;
    for (const { block, column } of group)
      placed.push({
        event: block.event,
        top: block.top,
        height: block.end - block.top,
        column,
        of,
      });
    group = [];
  };
  for (const block of blocks) {
    if (block.top >= until) close();
    const taken = group.filter((g) => g.block.end > block.top).map((g) => g.column);
    let column = 0;
    while (taken.includes(column)) column++;
    group.push({ block, column });
    until = Math.max(until, block.end);
  }
  close();
  return placed;
}

/* Repeating, in words and as a rule. */

const dayCodes = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const dayNames = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
const and = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");

export type Repeating = {
  every: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  /** For weeks: which days, 0 is Sunday. */
  days: number[];
  until: string | null;
  count: number | null;
};
const readRule = (rules: string[]) => {
  const rule = rules.find((r) => r.startsWith("RRULE:"))?.slice(6);
  return rule
    ? Object.fromEntries(rule.split(";").map((p) => p.split("=") as [string, string]))
    : null;
};
/** Null when it does not repeat, "other" when the form here cannot show it. */
export function repeatingOf(rules: string[]): Repeating | null | "other" {
  const rule = readRule(rules);
  if (!rule) return null;
  const { FREQ, INTERVAL, BYDAY, UNTIL, COUNT, WKST: _, ...rest } = rule;
  const days = (BYDAY ?? "").split(",").filter(Boolean);
  const plain = days.every((d) => dayCodes.includes(d as "MO"));
  if (Object.keys(rest).length || !plain || (days.length > 0 && FREQ !== "WEEKLY")) return "other";
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(FREQ ?? "")) return "other";
  return {
    every: FREQ as "DAILY",
    interval: Number(INTERVAL ?? 1),
    days: days.map((d) => dayCodes.indexOf(d as "MO")),
    until: UNTIL ? `${UNTIL.slice(0, 4)}-${UNTIL.slice(4, 6)}-${UNTIL.slice(6, 8)}` : null,
    count: COUNT ? Number(COUNT) : null,
  };
}
export const ruleOf = ({ every, interval, days, until, count }: Repeating) =>
  [
    `FREQ=${every}`,
    interval > 1 && `INTERVAL=${interval}`,
    every === "WEEKLY" && days.length > 0 && `BYDAY=${days.map((d) => dayCodes[d]).join(",")}`,
    until && `UNTIL=${until.replaceAll("-", "")}`,
    !until && count && `COUNT=${count}`,
  ]
    .filter(Boolean)
    .join(";");

const units = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" };
/** "Every 2 weeks on Monday and Friday, until 4 March 2027". */
export function repeatWords(rules: string[]) {
  const read = repeatingOf(rules);
  if (!read) return null;
  if (read === "other") {
    const freq = readRule(rules)?.FREQ as keyof typeof units | undefined;
    return freq && units[freq] ? `Repeats every ${units[freq]}, on certain days` : "Repeats";
  }
  const { every, interval, days, until, count } = read;
  const unit = units[every];
  const workdays = days.length === 5 && !days.includes(0) && !days.includes(6);
  return [
    workdays && interval === 1
      ? "Every working day"
      : `Every ${interval > 1 ? `${interval} ${unit}s` : unit}${days.length ? ` on ${and(days.map((d) => dayNames[d] as string))}` : ""}`,
    until && `until ${format(fromKey(until), "d MMMM yyyy")}`,
    !until && count && `${count} times`,
  ]
    .filter(Boolean)
    .join(", ");
}

export const answerWords = { yes: "Yes", no: "No", maybe: "Maybe", none: "No answer yet" } as const;
export const minutesWords = (minutes: number) =>
  minutes < 60
    ? `${minutes} minutes`
    : minutes % 1440 === 0
      ? `${minutes / 1440} ${minutes === 1440 ? "day" : "days"}`
      : minutes % 60 === 0
        ? `${minutes / 60} ${minutes === 60 ? "hour" : "hours"}`
        : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
/** "Central European Time", the same words the server puts into mail. */
export function zoneWords(zone: string) {
  if (zone === "UTC") return "UTC";
  const name = new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts(new Date())
    .find((p) => p.type === "timeZoneName")?.value;
  return name && !/^(GMT|UTC)/.test(name)
    ? name
    : `${zone.split("/").at(-1)?.replaceAll("_", " ")} time`;
}
const offsetIn = (zone: string, at: Date) =>
  new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
/** Whether a clock there shows something else at that moment. The name alone does not tell. */
export function otherClock(zone: string, at: Date) {
  try {
    return offsetIn(zone, at) !== offsetIn(Intl.DateTimeFormat().resolvedOptions().timeZone, at);
  } catch {
    return false;
  }
}
/** Half hours of a day, for choosing one. */
export const halfHours = Array.from({ length: 49 }, (_, i) => i * 30);
export const minuteOfDay = (minutes: number, clock: Clock) =>
  minutes === 1440 ? "midnight" : clockTime(new Date(2027, 0, 1, 0, minutes), clock);
/** What the address of an event is made of. */
export const splitKey = (key: string) => {
  const at = key.indexOf(" ");
  return at < 0 ? { id: key, original: "" } : { id: key.slice(0, at), original: key.slice(at + 1) };
};
