import { expect, it } from "vitest";
import { coming, dayName, deadline, ownWords, peopleNames, planTime, silence } from "./format";

const now = new Date(2026, 11, 28, 10, 0);
const on = (day: number, hour: number) => new Date(2026, 11, day, hour, 0);

it("says deadlines the way people do", () => {
  expect(deadline(on(28, 17), now)).toBe("By 5pm today");
  expect(deadline(on(29, 17), now)).toBe("By 5pm tomorrow");
  expect(deadline(on(27, 9), now)).toBe("Was due yesterday");
  expect(deadline(new Date(2027, 0, 14, 9), now)).toBe("By 14 January");
  expect(deadline(on(31, 11), now)).toBe("By Thursday at 11am");
});

it("names the day mail arrived", () => {
  expect(dayName(on(28, 1), now)).toBe("Today");
  expect(dayName(on(27, 23), now)).toBe("Yesterday");
  expect(dayName(on(4, 9), now)).toBe("Friday 4 December");
  expect(dayName(new Date(2025, 11, 5), now)).toBe("Friday 5 December 2025");
});

it("says when mail will leave", () => {
  expect(planTime(on(29, 8), now)).toBe("Tomorrow 8am");
  expect(planTime(new Date(2027, 0, 4, 8), now)).toBe("Mon 4 Jan, 8am");
  expect(coming(on(28, 18), now)).toBe("today at 6pm");
  expect(coming(on(29, 8), now)).toBe("tomorrow at 8am");
  expect(coming(on(31, 8), now)).toBe("on Thursday at 8am");
  expect(coming(new Date(2027, 0, 14, 8, 30), now)).toBe("on 14 January 2027 at 8:30am");
});

it("calls the reader You when nobody else is in the conversation", () => {
  expect(peopleNames([])).toBe("You");
  expect(peopleNames([{ name: "", address: "maya@x.example" }])).toBe("maya@x.example");
});

it("counts silence in days", () => {
  expect(silence(on(25, 9), now)).toBe("for 3 days");
  expect(silence(on(27, 23), now)).toBe("since yesterday");
});

it("keeps new words and drops quoted mail", () => {
  expect(ownWords("Yes, go ahead.\nMaya\n\nOn 3 Dec 2026, Sam wrote:\n> Can we?")).toEqual([
    "Yes, go ahead.",
    "Maya",
  ]);
  expect(ownWords("One line\nwrapped by hand.\n\nNext.")).toEqual([
    "One line\nwrapped by hand.",
    "Next.",
  ]);
});
