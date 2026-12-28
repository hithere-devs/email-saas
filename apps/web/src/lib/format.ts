import { addDays, format, isSameDay, isSameYear, isToday, isTomorrow, isYesterday } from "date-fns";
import type { Person } from "./trpc";

const clock = (date: Date) => format(date, date.getMinutes() ? "h:mmaaa" : "haaa");

/** Short time for list rows: "9:40am", "Yesterday", "Mon", "3 Dec". */
export function shortTime(date: Date, now = new Date()) {
  if (isSameDay(date, now)) return format(date, "h:mmaaa");
  if (isYesterday(date)) return "Yesterday";
  if (date > addDays(now, -6)) return format(date, "EEE");
  return format(date, isSameYear(date, now) ? "d MMM" : "d MMM yyyy");
}

/** For mid-sentence use: "today at 3:05pm", "yesterday at 9am", "on 3 Dec at 4pm". */
export function recently(date: Date) {
  const day = isToday(date)
    ? "today"
    : isYesterday(date)
      ? "yesterday"
      : `on ${format(date, "d MMM")}`;
  return `${day} at ${clock(date)}`;
}

export const fullTime = (date: Date) => format(date, "EEEE d MMMM yyyy, h:mmaaa");

/** Deadline or wake-up time: "Today 5pm", "Tomorrow 9am", "Thu 11am", "14 Jan". */
export function dayAndTime(date: Date, now = new Date()) {
  if (isToday(date)) return `Today ${clock(date)}`;
  if (isTomorrow(date)) return `Tomorrow ${clock(date)}`;
  if (date > now && date < addDays(now, 6)) return `${format(date, "EEE")} ${clock(date)}`;
  return format(date, isSameYear(date, now) ? "d MMM" : "d MMM yyyy");
}

export const isPressing = (due: Date, now = new Date()) => due < addDays(now, 2);

export const personName = (person: Person) => person.name || person.address;

export function peopleNames(people: Person[]) {
  const [first, second] = people;
  if (!first) return "No recipient";
  if (!second) return personName(first);
  const short = people.slice(0, 2).map((p) => p.name.split(" ")[0] || p.address);
  return short.join(", ") + (people.length > 2 ? ` +${people.length - 2}` : "");
}

export function fileSize(bytes: number) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
