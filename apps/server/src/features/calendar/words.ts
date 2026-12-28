import type { FeatureSettings } from "../settings";
import { addDays, dayOf } from "./time";

/** Times the way people write them in an email. Never seconds, never a bare date. */

type Style = Pick<FeatureSettings<"calendar">, "clock" | "sayZone" | "alsoZone">;
export const plainStyle: Style = { clock: "12", sayZone: true, alsoZone: "" };

const cache = new Map<string, Intl.DateTimeFormat>();
function formatted(date: Date, timeZone: string, options: Intl.DateTimeFormatOptions) {
  const key = `${timeZone} ${JSON.stringify(options)}`;
  let format = cache.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", { timeZone, ...options });
    cache.set(key, format);
  }
  return format.format(date);
}

export const clockText = (date: Date, zone: string, clock: Style["clock"] = "12") =>
  clock === "24"
    ? formatted(date, zone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : formatted(date, zone, { hour: "numeric", minute: "2-digit", hourCycle: "h12" })
        .replace(":00", "")
        .replace(/\s/g, "");
/** "Tuesday 5 January", with the year when it is not this one. */
export const dayText = (date: Date, zone: string, now = new Date()) =>
  formatted(date, zone, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(dayOf(date, zone).slice(0, 4) !== dayOf(now, zone).slice(0, 4) && { year: "numeric" }),
  }).replace(",", "");

/** "Central European Time" or "India Standard Time", the way people know them. */
export function zoneText(zone: string) {
  if (zone === "UTC") return "UTC";
  const name = new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts(new Date())
    .find((p) => p.type === "timeZoneName")?.value;
  return name && !/^(GMT|UTC)/.test(name)
    ? name
    : `${zone.split("/").at(-1)?.replaceAll("_", " ")} time`;
}

/** One offered time: "Tuesday 5 January at 10:00", and the clock elsewhere when asked for. */
export function slotText(start: Date, zone: string, style: Style, now = new Date()) {
  const text = `${dayText(start, zone, now)} at ${clockText(start, zone, style.clock)}`;
  const { alsoZone } = style;
  if (!alsoZone || alsoZone === zone) return text;
  const there = clockText(start, alsoZone, style.clock);
  const other =
    dayOf(start, alsoZone) === dayOf(start, zone) ? "" : `, ${dayText(start, alsoZone, now)}`;
  return `${text} (${there}${other} ${zoneText(alsoZone)})`;
}

type Whole = {
  allDay: boolean;
  start: Date;
  end: Date;
  day?: string | null;
  lastDay?: string | null;
};
/** The whole of an event: "Tuesday 5 January, 10:00 to 11:00 (Central European Time)". */
export function whenText(event: Whole, zone: string, style: Style = plainStyle, now = new Date()) {
  if (event.allDay && event.day) {
    const first = dayText(new Date(`${event.day}T12:00Z`), "UTC", now);
    const last = event.lastDay ?? event.day;
    return last === event.day
      ? `${first}, all day`
      : `${first} to ${dayText(new Date(`${last}T12:00Z`), "UTC", now)}`;
  }
  const { start, end } = event;
  const from = `${dayText(start, zone, now)}, ${clockText(start, zone, style.clock)}`;
  const sameDay =
    dayOf(start, zone) === dayOf(end, zone) ||
    (end.getTime() - start.getTime() < 12 * 3_600_000 &&
      addDays(dayOf(start, zone), 1) === dayOf(end, zone));
  const to = sameDay
    ? clockText(end, zone, style.clock)
    : `${dayText(end, zone, now)}, ${clockText(end, zone, style.clock)}`;
  return `${from} to ${to}${style.sayZone ? ` (${zoneText(zone)})` : ""}`;
}

/** The paragraph that goes into the mail. */
export function offerText(
  times: string[],
  zone: string,
  settings: Pick<
    FeatureSettings<"calendar">,
    "offerIntro" | "offerOutro" | "offerForm" | "sayZone"
  >,
) {
  if (!times.length) return "";
  const list =
    settings.offerForm === "list"
      ? times.map((t) => `- ${t}`).join("\n")
      : `${times.length > 1 ? `${times.slice(0, -1).join(", ")} or ${times.at(-1)}` : times[0]}.`;
  const note = settings.sayZone
    ? `${times.length > 1 ? "Times are" : "That is"} in ${zoneText(zone)}.`
    : "";
  return [
    settings.offerIntro.trim(),
    list,
    [note, settings.offerOutro.trim()].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join("\n\n");
}
