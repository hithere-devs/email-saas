import { expect, it } from "vitest";
import { isWorthKeeping, keepsMail, lastUser } from "./keep-mail";

it("keeps nothing until someone asks for it", async () => {
  expect(keepsMail()).toBe(false);
  expect(await lastUser()).toBeNull();
});

it("keeps mail, and never tasks, connections or sign-ins", () => {
  expect(isWorthKeeping([["threads"], { type: "infinite" }])).toBe(true);
  expect(isWorthKeeping([["thread"], { input: { id: "a" } }])).toBe(true);
  for (const path of ["agent", "agentKnows", "task", "phone", "welcome", "contacts"])
    expect(isWorthKeeping([[path]]), path).toBe(false);
  expect(isWorthKeeping(["left-out", "x"])).toBe(false);
});
