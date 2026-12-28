import { expect, it } from "vitest";
import { fieldValue, isScheduled, sendLaterChoices } from "./send-later";

const names = (now: Date) => sendLaterChoices(now).map((choice) => choice.name);

it("only offers times that are still ahead, soonest first", () => {
  const monday = new Date(2026, 11, 28, 10, 20);
  expect(names(monday)).toEqual([
    "In an hour",
    "This evening",
    "Tomorrow morning",
    "Monday morning",
  ]);
  expect(names(new Date(2026, 11, 28, 17, 30))).not.toContain("This evening");
  for (const now of [monday, new Date(2026, 11, 28, 3, 0), new Date(2027, 0, 3, 22, 0)]) {
    const times = sendLaterChoices(now).map((choice) => choice.at.getTime());
    expect(times.every((time) => time > now.getTime())).toBe(true);
    expect(new Set(times).size).toBe(times.length);
  }
});

it("does not offer Monday twice on a Sunday", () => {
  expect(names(new Date(2027, 0, 3, 12, 0))).toEqual([
    "In an hour",
    "This evening",
    "Tomorrow morning",
  ]);
});

it("tells the undo time from a chosen time", () => {
  expect(isScheduled(new Date(60_000), 0)).toBe(false);
  expect(isScheduled(new Date(300_000), 0)).toBe(true);
  expect(isScheduled(null)).toBe(false);
});

it("writes field values in local time", () => {
  expect(fieldValue(new Date(2026, 11, 29, 8, 5))).toBe("2026-12-29T08:05");
});
