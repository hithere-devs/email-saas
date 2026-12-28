import { expect, it } from "vitest";
import { listStops, placeInQueue, stopId } from "./queue";

const names = (ids: string[], skim: boolean) => listStops(ids, skim).map(stopId);

it("goes through cards, then one skim, then the end", () => {
  expect(names(["a", "b"], true)).toEqual(["a", "b", "skim", "end"]);
  expect(names([], false)).toEqual(["end"]);
});

it("moves on to the next card when one is finished", () => {
  const before = listStops(["a", "b", "c"], true);
  const at = placeInQueue(before, "b", 0);
  expect(at).toBe(1);
  const after = listStops(["a", "c"], true);
  expect(stopId(after[placeInQueue(after, "b", at)] ?? { kind: "end" })).toBe("c");
});

it("never runs past the end", () => {
  const after = listStops([], false);
  expect(placeInQueue(after, "skim", 4)).toBe(0);
});
