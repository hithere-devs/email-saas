import { describe, expect, it } from "vitest";
import { readCalendar, writeCalendar } from "./ics";
import { isRule, lastMoment, occurrences, shiftDays, splitAt, type Timing } from "./repeat";
import { dayOf, dayStart, fromWall, wallOf, zoneLike, zoneNamed } from "./time";

const wall = (text: string) => Date.parse(`${text}Z`);
const at = (text: string, zone: string) => fromWall(wall(text), zone);
const timed = (start: string, zone: string, rules: string[], minutes = 60): Timing => {
  const startAt = at(start, zone);
  return {
    allDay: false,
    startAt,
    endAt: new Date(startAt.getTime() + minutes * 60_000),
    timeZone: zone,
    rules,
  };
};
const starts = (e: Timing, from: string, to: string) =>
  occurrences(e, new Date(from), new Date(to)).map((o) => o.startAt.toISOString().slice(0, 16));

describe("clocks", () => {
  it("reads a time on the clock of a place, in summer and winter", () => {
    expect(at("2027-01-04T09:00", "Europe/Berlin").toISOString()).toBe("2027-01-04T08:00:00.000Z");
    expect(at("2027-07-05T09:00", "Europe/Berlin").toISOString()).toBe("2027-07-05T07:00:00.000Z");
    expect(at("2027-01-04T09:00", "Asia/Kolkata").toISOString()).toBe("2027-01-04T03:30:00.000Z");
  });
  it("moves a time that is skipped, and takes the first of a time that comes twice", () => {
    // 28 March 2027: 02:00 becomes 03:00. 31 October 2027: 03:00 becomes 02:00.
    expect(at("2027-03-28T02:30", "Europe/Berlin").toISOString()).toBe("2027-03-28T01:30:00.000Z");
    expect(at("2027-10-31T02:30", "Europe/Berlin").toISOString()).toBe("2027-10-31T00:30:00.000Z");
    expect(at("2027-03-14T02:30", "America/New_York").toISOString()).toBe(
      "2027-03-14T07:30:00.000Z",
    );
  });
  it("knows which day it is there, also where the day starts at one", () => {
    const now = new Date("2027-01-04T23:30Z");
    expect([dayOf(now, "Asia/Tokyo"), dayOf(now, "America/New_York")]).toEqual([
      "2027-01-05",
      "2027-01-04",
    ]);
    expect(wallOf(dayStart("2027-01-05", "Asia/Tokyo"), "Asia/Tokyo")).toBe(
      wall("2027-01-05T00:00"),
    );
  });
  it("understands the names other programs use", () => {
    expect(zoneNamed("W. Europe Standard Time")).toBe("Europe/Berlin");
    expect(zoneNamed("/mozilla.org/20050126_1/Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(zoneNamed("GMT")).toBe("UTC");
    expect(zoneNamed("Customized Time Zone")).toBeNull();
    expect(zoneLike([-300, -240])).toBe("America/New_York");
    expect(zoneLike([330])).toBe("Asia/Kolkata");
  });
});

describe("repeating events", () => {
  it("stay at the same hour when the clocks change", () => {
    const e = timed("2027-03-22T09:00", "Europe/Berlin", ["RRULE:FREQ=WEEKLY;BYDAY=MO"]);
    expect(starts(e, "2027-03-20", "2027-04-06")).toEqual([
      "2027-03-22T08:00",
      "2027-03-29T07:00",
      "2027-04-05T07:00",
    ]);
  });
  it("do not lose the night when their hour is skipped", () => {
    const e = timed("2027-03-27T02:30", "Europe/Berlin", ["RRULE:FREQ=DAILY;COUNT=3"]);
    expect(starts(e, "2027-03-01", "2027-04-06")).toEqual([
      "2027-03-27T01:30",
      "2027-03-28T01:30",
      "2027-03-29T00:30",
    ]);
  });
  it("end on time: a last moment in UTC, a last day, a count", () => {
    const daily = (rule: string) =>
      starts(timed("2027-01-04T20:00", "America/New_York", [rule]), "2027-01-01", "2027-02-01");
    // 8pm on the 6th in New York is already the 7th in UTC.
    expect(daily("RRULE:FREQ=DAILY;UNTIL=20270107T010000Z")).toHaveLength(3);
    expect(daily("RRULE:FREQ=DAILY;UNTIL=20270106")).toHaveLength(3);
    expect(daily("RRULE:FREQ=DAILY;COUNT=2")).toHaveLength(2);
  });
  it("leave out and add single times", () => {
    const e = timed("2027-01-04T09:00", "Europe/Berlin", [
      "RRULE:FREQ=WEEKLY;COUNT=4",
      "EXDATE;TZID=Europe/Berlin:20270111T090000",
      "EXDATE;VALUE=DATE:20270118",
      "RDATE:20270112T100000Z",
    ]);
    expect(starts(e, "2027-01-01", "2027-03-01")).toEqual([
      "2027-01-04T08:00",
      "2027-01-12T10:00",
      "2027-01-25T08:00",
    ]);
  });
  it("work far from their start, for the last Friday and for short months", () => {
    const e = timed("2019-01-25T15:00", "Europe/London", ["RRULE:FREQ=MONTHLY;BYDAY=-1FR"]);
    expect(starts(e, "2027-02-01", "2027-04-01")).toEqual(["2027-02-26T15:00", "2027-03-26T15:00"]);
    const end = timed("2027-01-31T09:00", "UTC", ["RRULE:FREQ=MONTHLY"]);
    expect(starts(end, "2027-01-01", "2027-06-01")).toEqual([
      "2027-01-31T09:00",
      "2027-03-31T09:00",
      "2027-05-31T09:00",
    ]);
  });
  it("shows something long that began before the window", () => {
    const trip = timed("2027-01-04T09:00", "UTC", [], 3 * 24 * 60);
    expect(starts(trip, "2027-01-06", "2027-01-07")).toHaveLength(1);
  });
  it("repeat whole days as days", () => {
    const e: Timing = {
      allDay: true,
      startAt: new Date("2027-03-26T00:00Z"),
      endAt: new Date("2027-03-28T00:00Z"),
      timeZone: "UTC",
      rules: ["RRULE:FREQ=WEEKLY;UNTIL=20270409"],
    };
    expect(
      occurrences(e, new Date("2027-03-01"), new Date("2027-05-01")).map((o) => o.original),
    ).toEqual(["2027-03-26", "2027-04-02", "2027-04-09"]);
  });
  it("survives a rule nobody can read", () => {
    expect(
      starts(timed("2027-01-04T09:00", "UTC", ["RRULE:FREQ=NEVER"]), "2027-01-01", "2027-02-01"),
    ).toEqual(["2027-01-04T09:00"]);
  });
  it("knows when the last one is over", () => {
    expect(lastMoment(timed("2027-01-04T09:00", "UTC", ["RRULE:FREQ=DAILY"]))).toBeNull();
    expect(
      lastMoment(timed("2027-01-04T09:00", "UTC", ["RRULE:FREQ=DAILY;COUNT=3"]))?.toISOString(),
    ).toBe("2027-01-06T10:00:00.000Z");
    expect(lastMoment(timed("2027-01-04T09:00", "UTC", []))?.toISOString()).toBe(
      "2027-01-04T10:00:00.000Z",
    );
  });
  it("can be cut in two, with the right number on each side", () => {
    const e = timed("2027-01-04T09:00", "Europe/Berlin", ["RRULE:FREQ=WEEKLY;COUNT=5"]);
    const cut = splitAt(e, "2027-01-18T08:00:00.000Z");
    expect(starts({ ...e, rules: cut?.before ?? [] }, "2027-01-01", "2027-06-01")).toHaveLength(2);
    const rest = timed("2027-01-18T09:00", "Europe/Berlin", cut?.after ?? []);
    expect(starts(rest, "2027-01-01", "2027-06-01")).toHaveLength(3);
    expect(cut?.first).toBe(false);
  });
  it("move to other weekdays together, or say that they cannot", () => {
    expect(shiftDays(["RRULE:FREQ=WEEKLY;BYDAY=FR,SA"], 1)).toEqual([
      "RRULE:FREQ=WEEKLY;BYDAY=SA,SU",
    ]);
    expect(shiftDays(["RRULE:FREQ=MONTHLY;BYDAY=2TU"], 1)).toBeNull();
  });
  it("allows ordinary rules only", () => {
    expect(isRule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270601T000000Z")).toBe(true);
    expect(isRule("FREQ=SECONDLY")).toBe(false);
    expect(isRule("FREQ=DAILY\nATTENDEE:x")).toBe(false);
  });
});

const outlook = `BEGIN:VCALENDAR
METHOD:REQUEST
BEGIN:VTIMEZONE
TZID:Our Own Zone
BEGIN:STANDARD
DTSTART:16010101T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010101T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:abc
SEQUENCE:2
DTSTAMP:20261228T100000Z
DTSTART;TZID="Our Own Zone":20270104T100000
DTEND;TZID="Our Own Zone":20270104T110000
SUMMARY;LANGUAGE=en:Budget\\, part 2
DESCRIPTION:Line one\\nJoin: https://teams.microsoft.com/l/meetup-join/19%3a
 abc?x=1
ORGANIZER;CN="Chen; Maya":mailto:Maya@Northwind.example
ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Sam:MAILTO:sam@rivera.example
ATTENDEE;CUTYPE=ROOM;CN=Room 4:mailto:room4@northwind.example
END:VEVENT
END:VCALENDAR`.replaceAll("\n", "\r\n");

describe("calendar files", () => {
  it("reads an invitation from Outlook with a zone of its own", () => {
    const read = readCalendar(outlook);
    expect(read?.method).toBe("REQUEST");
    expect(read?.events[0]).toMatchObject({
      uid: "abc",
      sequence: 2,
      title: "Budget, part 2",
      startAt: new Date("2027-01-04T09:00Z"),
      timeZone: "Europe/Berlin",
      link: "https://teams.microsoft.com/l/meetup-join/19%3aabc?x=1",
      organizer: { name: "Chen; Maya", address: "maya@northwind.example" },
      guests: [{ address: "sam@rivera.example", answer: "none" }],
    });
  });
  it("reads what it writes, and nothing in a title can add lines", () => {
    const [event] = readCalendar(outlook)?.events ?? [];
    if (!event) throw new Error("Nothing was read.");
    const title = "Sneaky\r\nATTENDEE:mailto:x@x.example; ü and 日本語 ".repeat(4).trim();
    const written = writeCalendar("REPLY", {
      ...event,
      title,
      rules: ["RRULE:FREQ=WEEKLY;COUNT=2"],
      guests: [{ name: 'S "am"', address: "sam@rivera.example", answer: "maybe" }],
      comment: "Maybe, a bit later",
    });
    expect(written.ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    const again = readCalendar(written.ics);
    expect(again?.method).toBe("REPLY");
    expect(again?.events).toHaveLength(1);
    expect(again?.events[0]).toMatchObject({
      uid: "abc",
      startAt: event.startAt,
      timeZone: "Europe/Berlin",
      rules: ["RRULE:FREQ=WEEKLY;COUNT=2"],
      guests: [{ name: "S am", answer: "maybe" }],
    });
    expect(again?.events[0]?.title.replace(/\s+/g, " ")).toBe(title.replace(/\s+/g, " "));
  });
  it("gives up quietly on something else", () => {
    expect(readCalendar("<html>Sign in</html>")).toBeNull();
    expect(
      readCalendar("BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:x\nEND:VEVENT\nEND:VCALENDAR")?.events,
    ).toEqual([]);
  });
});
