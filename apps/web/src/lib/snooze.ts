import { addDays, addHours, isWeekend, nextMonday, set } from "date-fns";

const at = (date: Date, hours: number) =>
  set(date, { hours, minutes: 0, seconds: 0, milliseconds: 0 });

export function snoozeChoices(now = new Date()) {
  const evening = at(now, 18);
  return [
    now < addHours(evening, -1)
      ? { name: "This evening", until: evening }
      : { name: "In three hours", until: addHours(now, 3) },
    { name: "Tomorrow", until: at(addDays(now, 1), 9) },
    ...(isWeekend(now) || now.getDay() === 5
      ? []
      : [{ name: "This weekend", until: at(addDays(now, 6 - now.getDay()), 10) }]),
    { name: "Next week", until: at(nextMonday(now), 9) },
  ];
}
