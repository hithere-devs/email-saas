import { RRuleTemporal } from "rrule-temporal";
import { originalKey, readDuration, readTime } from "./ics";
import { DAY, fromWall, wallOf } from "./time";

/** What is needed to know when something happens. Whole days are midnight in UTC. */
export type Timing = {
  allDay: boolean;
  startAt: Date;
  endAt: Date;
  timeZone: string;
  rules: string[];
};
export type Occurrence = { startAt: Date; endAt: Date; original: string };

const MOST = 1500;
const write = (wall: number) =>
  `${new Date(wall).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;

function parts(line: string) {
  const at = line.indexOf(":");
  const [name = "", ...params] = line.slice(0, at).split(";");
  return {
    name,
    value: line.slice(at + 1),
    zone: params.find((p) => p.startsWith("TZID="))?.slice(5),
  };
}
export const ruleOf = (rules: string[]) => {
  const line = rules.find((r) => r.startsWith("RRULE"));
  return line ? parts(line).value : null;
};

/**
 * The rule on the clock of the event's own place. The library then never sees a time zone, so a
 * time that is skipped once a year moves an hour instead of falling out of the series.
 */
function onTheClock(value: string, { allDay, timeZone }: Timing) {
  return value
    .split(";")
    .map((part) => {
      const [name = "", given = ""] = part.split("=");
      if (name.toUpperCase() !== "UNTIL") return part;
      const until = readTime(given, timeZone);
      if (!until) return "";
      const wall = allDay
        ? Date.parse(`${until.at.toISOString().slice(0, 10)}T00:00Z`)
        : until.allDay
          ? until.at.getTime() + DAY - 1000
          : wallOf(until.at, timeZone);
      return `UNTIL=${write(wall)}`;
    })
    .filter(Boolean)
    .join(";");
}

/** Dates written out in the rules, as moments. `whole` marks a day given for something with a time. */
function listed(rules: string[], name: string, zone: string) {
  return rules
    .map(parts)
    .filter((l) => l.name === name)
    .flatMap((l) =>
      l.value.split(",").flatMap((value) => {
        const [from = "", to] = value.split("/");
        const start = readTime(from, l.zone ?? zone);
        if (!start) return [];
        const end = to && (/^P/.test(to) ? null : readTime(to, l.zone ?? zone)?.at);
        const lasts = to && /^P/.test(to) ? readDuration(to) : undefined;
        return {
          at: start.at,
          whole: start.allDay,
          endAt: end || (lasts ? new Date(start.at.getTime() + lasts) : undefined),
        };
      }),
    );
}

/** Every time it happens between two moments, before looking at times that were changed one by one. */
export function occurrences(event: Timing, from: Date, to: Date): Occurrence[] {
  const { allDay, startAt, endAt, timeZone, rules } = event;
  const lasts = endAt.getTime() - startAt.getTime();
  const one = (at: Date, end = new Date(at.getTime() + lasts)): Occurrence => ({
    startAt: at,
    endAt: end,
    original: originalKey(at, allDay),
  });
  const zone = allDay ? "UTC" : timeZone;
  const all = new Map<number, Occurrence>();
  const add = (o: Occurrence) => all.set(o.startAt.getTime(), o);
  const rule = ruleOf(rules);
  // Its first time counts, also when the rule on its own would leave it out.
  add(one(startAt));
  if (rule) {
    try {
      const clock = wallOf(startAt, zone);
      const found = new RRuleTemporal({
        rruleString: `DTSTART:${write(clock)}\nRRULE:${onTheClock(rule, event)}`,
        maxIterations: 50_000,
      }).between(new Date(from.getTime() - lasts - DAY), new Date(to.getTime() + DAY), true);
      for (const at of found.slice(0, MOST)) add(one(fromWall(at.epochMilliseconds, zone)));
    } catch {
      // A rule nobody can read. The first time is still right.
    }
  }
  for (const { at, endAt: end } of listed(rules, "RDATE", zone)) add(one(at, end));
  for (const { at, whole } of listed(rules, "EXDATE", zone)) {
    if (whole && !allDay) {
      const day = at.toISOString().slice(0, 10);
      for (const key of all.keys())
        if (new Date(wallOf(new Date(key), zone)).toISOString().startsWith(day)) all.delete(key);
    } else all.delete(at.getTime());
  }
  return [...all.values()]
    .filter((o) => o.startAt < to && (o.endAt > from || o.startAt >= from))
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
}

/** After this moment nothing of it happens any more. Null when it goes on, or cannot be known. */
export function lastMoment(event: Timing): Date | null {
  const rule = ruleOf(event.rules);
  const dates = listed(event.rules, "RDATE", event.timeZone).map(
    (d) => d.endAt?.getTime() ?? d.at.getTime() + (event.endAt.getTime() - event.startAt.getTime()),
  );
  const latest = Math.max(event.endAt.getTime(), ...dates);
  if (!rule) return new Date(latest);
  const lasts = event.endAt.getTime() - event.startAt.getTime();
  const until = rule.match(/UNTIL=([\dTZ]+)/i)?.[1];
  if (until) {
    const at = readTime(until, event.timeZone);
    return at && new Date(Math.max(latest, at.at.getTime() + lasts + DAY));
  }
  const count = Number(rule.match(/COUNT=(\d+)/i)?.[1]);
  if (!count || count > 1000) return null;
  const far = new Date(event.startAt.getTime() + 100 * 366 * DAY);
  const last = occurrences({ ...event, rules: [`RRULE:${rule}`] }, event.startAt, far).at(-1);
  return last ? new Date(Math.max(latest, last.endAt.getTime())) : null;
}

const without = (rule: string, ...names: string[]) =>
  rule
    .split(";")
    .filter((part) => part && !names.includes(part.split("=")[0]?.toUpperCase() ?? ""))
    .join(";");

/** Cuts a series in two at one of its times: the rules before it, and the rules from it on. */
export function splitAt(event: Timing, original: string) {
  const rule = ruleOf(event.rules);
  if (!rule) return null;
  const at = new Date(original.length === 10 ? `${original}T00:00Z` : original);
  const others = event.rules.filter((r) => !r.startsWith("RRULE"));
  const count = Number(rule.match(/COUNT=(\d+)/i)?.[1]);
  // Excluded times count too, so they have to be left in here.
  const plain = { ...event, rules: [`RRULE:${rule}`] };
  const passed = count
    ? occurrences(plain, event.startAt, at).filter((o) => o.startAt < at).length
    : 0;
  const last = new Date(at.getTime() - (event.allDay ? DAY : 1000));
  const until = event.allDay
    ? last.toISOString().slice(0, 10).replaceAll("-", "")
    : write(last.getTime());
  return {
    before: [`RRULE:${without(rule, "UNTIL", "COUNT")};UNTIL=${until}`, ...others],
    after: [
      `RRULE:${without(rule, "COUNT")}${count ? `;COUNT=${Math.max(1, count - passed)}` : ""}`,
      ...others,
    ],
    /** Nothing is left of the old series when it is cut at its first time. */
    first: at.getTime() <= event.startAt.getTime(),
  };
}

const days = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** When a series moves to another day, "every Monday" has to become "every Tuesday". */
export function shiftDays(rules: string[], by: number): string[] | null {
  if (!by) return rules;
  const rule = ruleOf(rules);
  if (!rule) return rules;
  if (/BYMONTHDAY|BYYEARDAY|BYWEEKNO|BYSETPOS|BYDAY=[^;]*\d/i.test(rule)) return null;
  const moved = rule.replace(
    /BYDAY=([^;]+)/i,
    (_, list: string) =>
      `BYDAY=${list
        .split(",")
        .map((day) => days[(((days.indexOf(day.trim().toUpperCase()) + by) % 7) + 7) % 7])
        .join(",")}`,
  );
  return rules.map((r) => (r.startsWith("RRULE") ? `RRULE:${moved}` : r));
}

const allowed =
  /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;(INTERVAL=\d{1,3}|COUNT=\d{1,3}|UNTIL=\d{8}(T\d{6}Z)?|WKST=[A-Z]{2}|BYDAY=[-\dA-Z,]{2,40}|BYMONTHDAY=-?\d{1,2}|BYMONTH=\d{1,2}|BYSETPOS=-?\d))*$/;
/** Rules people and models may write. Nothing that runs every second. */
export const isRule = (rule: string) => allowed.test(rule);

/** Moves a whole series the way one of its times was moved, with the dates that were left out. */
export function moveSeries(series: Timing, before: Timing, after: Timing) {
  const wall = (t: Timing) => (t.allDay ? t.startAt.getTime() : wallOf(t.startAt, t.timeZone));
  const dayOf = (at: number) => Math.floor(at / DAY);
  const by = dayOf(wall(after)) - dayOf(wall(before));
  const time = wall(after) - dayOf(wall(after)) * DAY;
  const moved = (at: Date) => {
    const day = dayOf(series.allDay ? at.getTime() : wallOf(at, series.timeZone)) + by;
    return after.allDay ? new Date(day * DAY) : fromWall(day * DAY + time, after.timeZone);
  };
  const rules = shiftDays(series.rules, by);
  if (!rules) return null;
  const dates = (name: string) =>
    listed(series.rules, name, series.timeZone).map(({ at }) =>
      after.allDay
        ? `${name};VALUE=DATE:${moved(at).toISOString().slice(0, 10).replaceAll("-", "")}`
        : `${name}:${write(moved(at).getTime())}`,
    );
  const startAt = moved(series.startAt);
  return {
    allDay: after.allDay,
    timeZone: after.timeZone,
    startAt,
    endAt: new Date(startAt.getTime() + after.endAt.getTime() - after.startAt.getTime()),
    rules: [...rules.filter((r) => r.startsWith("RRULE")), ...dates("EXDATE"), ...dates("RDATE")],
    moved,
  };
}
