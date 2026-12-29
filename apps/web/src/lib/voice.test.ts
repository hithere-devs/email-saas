import { expect, it, vi } from "vitest";
import { fillIn } from "./saved-texts";
import { joinSpoken, speakable } from "./voice";

vi.mock("./trpc", () => ({ useTRPC: vi.fn() }));
vi.mock("./use-features", () => ({ useFeature: vi.fn() }));

it("adds what was said to what is there", () => {
  expect(joinSpoken("", " hello ")).toBe("hello");
  expect(joinSpoken("Write to Maya", "about the budget")).toBe("Write to Maya about the budget");
  expect(joinSpoken("One\n", "two")).toBe("One\ntwo");
  expect(joinSpoken("Kept", "")).toBe("Kept");
});

it("reads out words, and not links, marks or IDs", () => {
  expect(speakable("**Done** [mail:1a2b3c4d]. See https://x.example/a?b=1 now")).toBe(
    "Done. See a link now",
  );
});

it("fills in a saved text, and leaves a gap for what nobody knows", () => {
  const maya = { name: "Maya Chen", address: "maya@x.example" };
  expect(fillIn("<p>Hi {first name}, from {My Name}</p>", maya, "Sam")).toBe(
    "<p>Hi Maya, from Sam</p>",
  );
  expect(fillIn("Hi {first name}", undefined, "Sam")).toBe("Hi [first name]");
  expect(fillIn("Hi {name}", { name: "<b>x", address: "" }, "Sam")).toBe("Hi &lt;b&gt;x");
});
