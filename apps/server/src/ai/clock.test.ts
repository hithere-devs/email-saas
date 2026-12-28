import { expect, it } from "vitest";
import { calendar, fromLocal, isTimeZone, localTime, matchWeekday } from "./clock";

const iso = (text: string, zone: string) => fromLocal(text, zone)?.toISOString();

it("reads times on the user's own clock", () => {
  expect(iso("2027-01-04T17:00", "Asia/Kolkata")).toBe("2027-01-04T11:30:00.000Z");
  expect(iso("2027-01-04T17:00:00Z", "Asia/Kolkata")).toBe("2027-01-04T11:30:00.000Z");
  expect(iso("2027-01-04", "America/New_York")).toBe("2027-01-04T22:00:00.000Z");
  expect(iso("2027-07-04 09:00", "America/New_York")).toBe("2027-07-04T13:00:00.000Z");
});

it("copes with the day the clocks change", () => {
  // New York moves forward at 2am on 14 March 2027.
  expect(iso("2027-03-14T01:30", "America/New_York")).toBe("2027-03-14T06:30:00.000Z");
  expect(iso("2027-03-14T09:00", "America/New_York")).toBe("2027-03-14T13:00:00.000Z");
});

it("ignores what is not a date", () => {
  expect(fromLocal("next week", "UTC")).toBeNull();
  expect(fromLocal("2027-13-40", "UTC")).toBeNull();
});

it("names the coming days where the user is, not where the server is", () => {
  const now = new Date("2026-12-28T20:00:00Z");
  expect(localTime(now, "Asia/Kolkata")).toBe("2026-12-29 01:30");
  expect(calendar(now, "Asia/Kolkata")).toContain("Tuesday (today) 2026-12-29");
  expect(calendar(now, "UTC")).toContain("Monday (today) 2026-12-28");
  expect(calendar(now, "UTC")).toContain("Thursday 2026-12-31");
});

it("knows real time zones", () => {
  expect(isTimeZone("Asia/Kolkata")).toBe(true);
  expect(isTimeZone("Moon/Base")).toBe(false);
});

it("corrects a date that is not the weekday the email named", () => {
  const sent = new Date("2026-12-28T10:00:00Z"); // a Monday
  const fix = (due: string, said: string) =>
    matchWeekday(new Date(due), said, sent, "UTC").toISOString().slice(0, 16);
  expect(fix("2027-01-01T17:00Z", "by Thursday")).toBe("2026-12-31T17:00");
  expect(fix("2026-12-31T15:00Z", "Thursday at 3pm")).toBe("2026-12-31T15:00");
  expect(fix("2027-01-07T17:00Z", "Thursday next week")).toBe("2027-01-07T17:00");
  expect(fix("2027-01-02T17:00Z", "by Monday")).toBe("2027-01-04T17:00");
  expect(fix("2027-01-15T17:00Z", "Thursday 14 January")).toBe("2027-01-15T17:00");
  expect(fix("2027-01-01T17:00Z", "Thursday or Saturday")).toBe("2027-01-01T17:00");
  expect(fix("2027-01-01T17:00Z", "end of the month")).toBe("2027-01-01T17:00");
});
