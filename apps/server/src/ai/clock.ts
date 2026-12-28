/*
 * Models see and write plain local times. They are poor at time zones and weekdays,
 * so both are worked out here instead.
 */

export function isTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** "2027-01-04 15:00" on the clock of someone in that time zone. */
export function localTime(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

const asUtc = (local: string) => new Date(`${local.replace(" ", "T")}:00Z`).getTime();

/**
 * Reads a local time the model wrote. Any zone it added out of habit is ignored.
 * A day without a time means the end of the working day.
 */
export function fromLocal(text: string, timeZone: string) {
  const [, day, clock = "17:00"] =
    text.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/) ?? [];
  if (!day) return null;
  const wanted = asUtc(`${day} ${clock}`);
  if (Number.isNaN(wanted)) return null;
  // Shift by the zone's offset, twice, because the offset can change with the clocks in between.
  let guess = wanted;
  for (let i = 0; i < 2; i++) guess += wanted - asUtc(localTime(new Date(guess), timeZone));
  return new Date(guess);
}

/** The current time and the next two weeks by name, so "by Thursday" becomes the right date. */
export function calendar(now: Date, timeZone: string) {
  const days = Array.from({ length: 14 }, (_, i) => {
    const date = new Date(now.getTime() + i * 86_400_000);
    const name = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone }).format(date);
    const word = i === 0 ? " (today)" : i === 1 ? " (tomorrow)" : "";
    return `${name}${word} ${localTime(date, timeZone).slice(0, 10)}`;
  });
  return `Now: ${localTime(now, timeZone)}\nCalendar: ${days.join(", ")}`;
}

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * Checks the model's date against the words in the email. If the email says "Thursday" and the
 * date is another day, the first Thursday after the email was sent wins, at the same time of day.
 */
export function matchWeekday(due: Date, said: string, sentAt: Date, timeZone: string) {
  const named = weekdays.filter((day) => new RegExp(`\\b${day}`, "i").test(said));
  // A written date, or several days, is not ours to second-guess.
  if (named.length !== 1 || /\d{1,2}(st|nd|rd|th)?\s+[a-z]{3}|[a-z]{3,}\s+\d{1,2}\b/i.test(said))
    return due;
  const wanted = weekdays.indexOf(named[0] as string);
  const dayOf = (date: Date) =>
    new Date(`${localTime(date, timeZone).slice(0, 10)}T12:00:00Z`).getUTCDay();
  if (dayOf(due) === wanted) return due;
  const ahead = (wanted - dayOf(sentAt) + 7) % 7 || 7;
  const day = localTime(new Date(sentAt.getTime() + ahead * 86_400_000), timeZone).slice(0, 10);
  return fromLocal(`${day} ${localTime(due, timeZone).slice(11)}`, timeZone) ?? due;
}
