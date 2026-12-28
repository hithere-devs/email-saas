import { expect, it } from "vitest";
import { history, newsLine } from "./sent";

const maya = { name: "Maya Chen", address: "maya@x.example" };
const omar = { name: "Omar", address: "omar@x.example" };
const sentAt = new Date("2026-12-28T10:00:00Z");
const now = new Date("2026-12-28T12:00:00Z");
const at = new Date("2026-12-28T11:00:00Z");
const base = { sentAt, to: [maya], cc: [], delivery: [], tracking: null };
const tracked = {
  messageId: "m",
  opens: 0,
  lastOpenedAt: null,
  autoLoadedAt: null,
  lastClickedAt: null,
  links: [],
  events: [],
};
const texts = (...input: Parameters<typeof history>) => history(...input).map((s) => s.text);

it("tells the story of a sent email without claiming too much", () => {
  expect(texts(base, null, new Date(sentAt.getTime() + 1000))).toEqual([
    "Sent",
    "This one is not tracked, so opens are unknown.",
  ]);
  expect(texts({ ...base, tracking: tracked }, null, now)).toEqual([
    "Sent",
    "Delivered. No mail server reported a problem.",
    "Not opened yet",
  ]);
  const events = [
    { kind: "open" as const, at, url: null },
    { kind: "click" as const, at, url: "https://www.a.example/plan/" },
  ];
  expect(texts({ ...base, tracking: { ...tracked, opens: 1, events } }, at, now)).toEqual([
    "Sent",
    "Delivered. No mail server reported a problem.",
    "Opened",
    "Clicked a.example/plan",
    "Answered",
  ]);
  // With several people nobody can say who it was.
  expect(texts({ ...base, cc: [omar], tracking: { ...tracked, events } }, null, now)).toContain(
    "Opened by one of them",
  );
});

it("says who did not get it and why", () => {
  const reason = "This address does not exist";
  const delivery = [
    { address: omar.address, state: "failed" as const, reason, at: at.toISOString() },
  ];
  const steps = history({ ...base, to: [maya, omar], delivery }, null, now);
  expect(steps[1]).toMatchObject({
    text: "Not delivered to omar@x.example. This address does not exist.",
    trouble: true,
  });
  expect(steps.some((s) => s.text.startsWith("Delivered"))).toBe(false);
});

it("puts news in one line", () => {
  const open = { kind: "open" as const, subject: "Budget", to: [maya] };
  expect(newsLine([])).toBeNull();
  expect(newsLine([open, open])).toBe('Maya opened "Budget"');
  expect(newsLine([open, { ...open, kind: "click" }])).toBe('Maya clicked a link in "Budget"');
  expect(newsLine([{ ...open, to: [maya, omar] }])).toBe('Someone opened "Budget"');
  expect(newsLine([open, { ...open, subject: "Plan" }])).toBe("2 of your emails were opened");
});
