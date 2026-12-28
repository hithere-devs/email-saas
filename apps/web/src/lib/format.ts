import {
  addDays,
  differenceInCalendarDays,
  format,
  isSameDay,
  isSameYear,
  isToday,
  isTomorrow,
  isYesterday,
} from "date-fns";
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

/** The day mail arrived: "Today", "Yesterday", "Friday 4 December". */
export function dayName(date: Date, now = new Date()) {
  const days = differenceInCalendarDays(now, date);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return format(date, isSameYear(date, now) ? "EEEE d MMMM" : "EEEE d MMMM yyyy");
}

export const fullTime = (date: Date) => format(date, "EEEE d MMMM yyyy, h:mmaaa");

/** Deadline or wake-up time: "Today 5pm", "Tomorrow 9am", "Thu 11am", "14 Jan". */
export function dayAndTime(date: Date, now = new Date()) {
  if (isToday(date)) return `Today ${clock(date)}`;
  if (isTomorrow(date)) return `Tomorrow ${clock(date)}`;
  if (date > now && date < addDays(now, 6)) return `${format(date, "EEE")} ${clock(date)}`;
  return format(date, isSameYear(date, now) ? "d MMM" : "d MMM yyyy");
}

/** A deadline as you would say it: "By 5pm tomorrow", "By Thursday at 11am", "Was due 3 December". */
export function deadline(date: Date, now = new Date()) {
  const days = differenceInCalendarDays(date, now);
  if (date < now) {
    if (days === 0) return `Was due at ${clock(date)} today`;
    return days === -1 ? "Was due yesterday" : `Was due ${format(date, "d MMMM")}`;
  }
  if (days === 0) return `By ${clock(date)} today`;
  if (days === 1) return `By ${clock(date)} tomorrow`;
  if (days < 7) return `By ${format(date, "EEEE")} at ${clock(date)}`;
  return `By ${format(date, "d MMMM")}`;
}

/** The day a notice is about: "Today", "Tomorrow", "Thu 31 Dec". */
export function noticeDay(date: Date, now = new Date()) {
  const days = differenceInCalendarDays(date, now);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  return format(date, "EEE d MMM");
}

/** When planned mail leaves, never without its hour: "Tomorrow 8am", "Mon 4 Jan, 8am". */
export function planTime(date: Date, now = new Date()) {
  const days = differenceInCalendarDays(date, now);
  const day = noticeDay(date, now);
  return `${day}${days === 0 || days === 1 ? "" : ","} ${clock(date)}`;
}

/** A coming moment for mid-sentence use: "today at 6pm", "tomorrow at 8am", "on Monday at 8am". */
export function coming(date: Date, now = new Date()) {
  const days = differenceInCalendarDays(date, now);
  const day =
    days === 0
      ? "today"
      : days === 1
        ? "tomorrow"
        : `on ${format(date, days > 0 && days < 7 ? "EEEE" : isSameYear(date, now) ? "d MMMM" : "d MMMM yyyy")}`;
  return `${day} at ${clock(date)}`;
}

/** How long someone has been silent: "today", "since yesterday", "for 3 days". */
export function silence(since: Date, now = new Date()) {
  const days = differenceInCalendarDays(now, since);
  return days < 1 ? "today" : days === 1 ? "since yesterday" : `for ${days} days`;
}

/** What a conversation wants, or its subject. Models sometimes end a request with a full stop. */
export const lead = (row: { ask: string | null; subject: string }) =>
  row.ask?.replace(/\.$/, "") || row.subject;

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** The words of a message without the older mail quoted under it, one string per paragraph. */
export function ownWords(text: string) {
  const own = text.split(/\n\s*(?:On .{5,120} wrote:|-{2,} ?Original Message ?-{2,}|>)/)[0]?.trim();
  // Text made from HTML has one line per paragraph. Mail written as plain text leaves blank lines.
  return (own || text.trim()).split(/\n{2,}/.test(own ?? "") ? /\n{2,}/ : /\n/).filter(Boolean);
}

export const isPressing = (due: Date, now = new Date()) => due < addDays(now, 2);

export const personName = (person: Person) => person.name || person.address;

export function peopleNames(people: Person[]) {
  const [first, second] = people;
  // Only the reader is in a note they sent to themselves.
  if (!first) return "You";
  if (!second) return personName(first);
  const short = people.slice(0, 2).map((p) => p.name.split(" ")[0] || p.address);
  return short.join(", ") + (people.length > 2 ? ` +${people.length - 2}` : "");
}

export function fileSize(bytes: number) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
