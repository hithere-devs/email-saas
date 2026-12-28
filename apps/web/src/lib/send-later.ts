import { addDays, addHours, addMinutes, format, isWeekend, nextMonday, set } from "date-fns";

const at = (date: Date, hours: number) =>
  set(date, { hours, minutes: 0, seconds: 0, milliseconds: 0 });

/** Times people usually mean by "later", soonest first. */
export function sendLaterChoices(now = new Date()) {
  const morning = at(now, 8);
  const evening = at(now, 18);
  const tomorrow = at(addDays(now, 1), 8);
  const monday = at(nextMonday(now), 8);
  return [
    { name: "In an hour", at: set(addHours(now, 1), { seconds: 0, milliseconds: 0 }) },
    // After midnight, "this morning" is still ahead.
    ...(now < addHours(morning, -2) ? [{ name: "This morning", at: morning }] : []),
    ...(now < addHours(evening, -2) ? [{ name: "This evening", at: evening }] : []),
    { name: "Tomorrow morning", at: tomorrow },
    ...(monday.getTime() !== tomorrow.getTime() || isWeekend(now)
      ? [{ name: "Monday morning", at: monday }].filter(
          (c) => c.at.getTime() !== tomorrow.getTime(),
        )
      : []),
  ];
}

/** Anything closer is just the undo time. The server draws the same line. */
export const SCHEDULED_AFTER_MS = 2 * 60_000;

export const isScheduled = (sendAt: Date | null, now = Date.now()) =>
  Boolean(sendAt && sendAt.getTime() - now > SCHEDULED_AFTER_MS);

/** The value a date and time field needs, in the reader's own time. */
export const fieldValue = (date: Date) => format(date, "yyyy-MM-dd'T'HH:mm");

export const earliest = (now = new Date()) => addMinutes(now, 5);
