import { expect, it } from "vitest";
import { findGap, splitGaps } from "./gaps";

it("finds words left for a person to fill in, but not citations", () => {
  expect(findGap("Would [another time] work?")).toEqual({
    start: 6,
    end: 20,
    text: "[another time]",
  });
  expect(findGap("Jonas prefers 60 days [1].")).toBeNull();
  expect(findGap("See [1] and [date].")?.text).toBe("[date]");
});

it("splits text without losing a character", () => {
  const text = "On [day] at [time], thanks [2]";
  const parts = splitGaps(text);
  expect(parts.map((part) => part.text).join("")).toBe(text);
  expect(parts.filter((part) => part.gap).map((part) => part.text)).toEqual(["[day]", "[time]"]);
});
