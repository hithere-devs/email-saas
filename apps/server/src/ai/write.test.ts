import { expect, it } from "vitest";
import { tidySort } from "./write";

it("cleans up loose model answers", () => {
  const base = { lane: "reply" as const, summary: " Hi. ", dueAt: null };
  expect(tidySort({ ...base, ask: "None" }).ask).toBeNull();
  expect(tidySort({ ...base, ask: " Pay the deposit " })).toMatchObject({
    ask: "Pay the deposit",
    summary: "Hi.",
  });
  expect(tidySort({ ...base, ask: null, dueAt: "next week" }).dueAt).toBeNull();
  expect(tidySort({ ...base, lane: "rest", ask: "Buy now", dueAt: "2027-01-01" })).toMatchObject({
    ask: null,
    dueAt: null,
  });
});
