import { expect, it } from "vitest";
import { deadline, ownWords, silence } from "./format";

const now = new Date(2026, 11, 28, 10, 0);
const on = (day: number, hour: number) => new Date(2026, 11, day, hour, 0);

it("says deadlines the way people do", () => {
  expect(deadline(on(28, 17), now)).toBe("By 5pm today");
  expect(deadline(on(29, 17), now)).toBe("By 5pm tomorrow");
  expect(deadline(on(27, 9), now)).toBe("Was due yesterday");
  expect(deadline(new Date(2027, 0, 14, 9), now)).toBe("By 14 January");
  expect(deadline(on(31, 11), now)).toBe("By Thursday at 11am");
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
