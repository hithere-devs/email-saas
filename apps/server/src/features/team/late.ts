import { fromLocal, localTime } from "../../ai/clock";
import type { ShareSettings } from "./share";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * The moment before which mail has waited for this many hours. Weekends can be left out of the
 * count, so what came in on Friday evening is not late on Monday morning.
 */
export function waitedSince(now: Date, hours: number, countWeekends: boolean, timeZone: string) {
  if (countWeekends) return new Date(now.getTime() - hours * HOUR);
  let left = hours * HOUR;
  let at = now;
  for (;;) {
    const date = localTime(new Date(at.getTime() - 1), timeZone).slice(0, 10);
    const noon = new Date(`${date}T12:00:00Z`);
    const day = noon.getUTCDay();
    const back = (days: number) =>
      fromLocal(
        `${new Date(noon.getTime() - days * DAY).toISOString().slice(0, 10)}T00:00`,
        timeZone,
      ) as Date;
    if (day === 0 || day === 6) {
      at = back(day === 0 ? 1 : 0);
      continue;
    }
    const monday = back(day - 1);
    const stretch = at.getTime() - monday.getTime();
    if (left <= stretch) return new Date(at.getTime() - left);
    left -= stretch;
    at = monday;
  }
}

export const lateSince = (settings: ShareSettings, timeZone: string, now: Date) =>
  waitedSince(now, settings.lateHours, settings.countWeekends, timeZone);
