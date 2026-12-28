import { describe, expect, it } from "vitest";
import {
  daysShown,
  type Happening,
  onDay,
  periodTitle,
  placeOnDay,
  repeatingOf,
  repeatWords,
  ruleOf,
  timeRange,
  whenLine,
} from "./lib";

const event = (from: string, to: string, more: Partial<Happening> = {}): Happening =>
  ({
    key: `${from} ${to}`,
    title: from,
    start: new Date(from),
    end: new Date(to),
    allDay: false,
    day: null,
    lastDay: null,
    ...more,
  }) as Happening;
const day = new Date("2027-01-05T00:00");

describe("a day on screen", () => {
  it("puts what overlaps side by side, and the rest at full width", () => {
    const placed = placeOnDay(
      [
        event("2027-01-05T09:00", "2027-01-05T10:00"),
        event("2027-01-05T09:30", "2027-01-05T11:00"),
        event("2027-01-05T10:00", "2027-01-05T10:30"),
        event("2027-01-05T12:00", "2027-01-05T13:00"),
      ],
      day,
    );
    expect(placed.map((p) => [p.top, p.height, p.column, p.of])).toEqual([
      [540, 60, 0, 2],
      [570, 90, 1, 2],
      [600, 30, 0, 2],
      [720, 60, 0, 1],
    ]);
  });
  it("shows the part of a night that belongs to this day, and nothing too small to touch", () => {
    const night = event("2027-01-04T22:00", "2027-01-05T02:00");
    const short = event("2027-01-05T23:58", "2027-01-05T23:59");
    expect(placeOnDay([night, short], day).map((p) => [p.top, p.height])).toEqual([
      [0, 120],
      [1416, 24],
    ]);
  });
  it("keeps whole days on their own days", () => {
    const trip = event("2027-01-04T23:00Z", "2027-01-06T23:00Z", {
      allDay: true,
      day: "2027-01-05",
      lastDay: "2027-01-06",
    });
    const on = (d: string) => onDay(trip, new Date(`${d}T12:00`));
    expect([on("2027-01-04"), on("2027-01-05"), on("2027-01-06"), on("2027-01-07")]).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(placeOnDay([trip], day)).toEqual([]);
  });
  it("starts the week where the person starts it", () => {
    const first = (start: 0 | 1 | 6) => daysShown("week", day, start)[0]?.getDate();
    expect([first(1), first(0), first(6)]).toEqual([4, 3, 2]);
    expect(periodTitle("week", daysShown("week", new Date("2027-01-31T12:00"), 0))).toBe(
      "Jan to Feb 2027",
    );
  });
});

describe("words", () => {
  it("says times briefly", () => {
    const at = (t: string) => new Date(`2027-01-05T${t}`);
    expect(timeRange(at("09:00"), at("10:30"), "12")).toBe("9 to 10:30am");
    expect(timeRange(at("11:30"), at("13:00"), "12")).toBe("11:30am to 1pm");
    expect(timeRange(at("09:00"), at("10:30"), "24")).toBe("09:00 to 10:30");
    expect(whenLine(event("2027-01-05T22:00", "2027-01-06T01:00"), "24")).toContain(
      ", 22:00 to 01:00",
    );
  });
  it("says how something repeats, and writes the same rule again", () => {
    const words = (rule: string) => repeatWords([`RRULE:${rule}`]);
    expect(words("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;UNTIL=20270304")).toBe(
      "Every 2 weeks on Monday and Friday, until 4 March 2027",
    );
    expect(words("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR")).toBe("Every working day");
    expect(words("FREQ=MONTHLY;BYDAY=2TU")).toBe("Repeats every month, on certain days");
    expect(repeatWords([])).toBeNull();
    const rule = "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=6";
    const read = repeatingOf([`RRULE:${rule}`]);
    expect(read && read !== "other" && ruleOf(read)).toBe(rule);
  });
});
