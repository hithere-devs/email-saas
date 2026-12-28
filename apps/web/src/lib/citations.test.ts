import { expect, it } from "vitest";
import { splitCitations } from "./citations";

it("finds single, listed and ranged citations", () => {
  expect(splitCitations("He said 60 days [10]. Also [1, 3] and [6-8]")).toEqual([
    { at: 0, text: "He said 60 days" },
    { at: 15, numbers: [10] },
    { at: 20, text: ". Also" },
    { at: 26, numbers: [1, 3] },
    { at: 33, text: " and" },
    { at: 37, numbers: [6, 7, 8] },
  ]);
});

it("leaves gaps for a person alone", () => {
  expect(splitCitations("Would [another time] work?")).toEqual([
    { at: 0, text: "Would [another time] work?" },
  ]);
});
