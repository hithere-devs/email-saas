import { describe, expect, it } from "vitest";
import { htmlToText } from "./html";
import { parseQuery } from "./query";
import { sortByRules } from "./rules";
import { searchTerms } from "./search";

const me = { name: "Sam", address: "sam@rivera.example" };
const maya = { name: "Maya Chen", address: "maya@northwind.example" };
const base = { from: maya, to: [me], outgoing: false, myAddress: me.address };

describe("sorting by rules", () => {
  it("puts a direct request in Reply and shows the request", () => {
    expect(
      sortByRules({ ...base, text: "The plan is ready. Can you confirm the budget?" }),
    ).toEqual({ lane: "reply", ask: "Can you confirm the budget?" });
  });
  it("does not ask for a reply when the user is not a recipient", () => {
    expect(sortByRules({ ...base, to: [maya], text: "Can you check this?" }).lane).toBe("read");
  });
  it("sends newsletters to Rest, even when they ask questions", () => {
    expect(
      sortByRules({ ...base, text: "Ready to save?", unsubscribeUrl: "https://x.example" }).lane,
    ).toBe("rest");
  });
  it("sends automated notices to Read", () => {
    const from = { name: "Bank", address: "no-reply@bank.example" };
    expect(sortByRules({ ...base, from, text: "Can you confirm?" }).lane).toBe("read");
  });
  it("waits when the user asked the last question", () => {
    expect(
      sortByRules({
        ...base,
        from: me,
        to: [maya],
        outgoing: true,
        text: "Could you send a draft?",
      }),
    ).toEqual({ lane: "waiting", ask: "Waiting on Maya" });
  });
  it("ignores requests in quoted history", () => {
    const text = "Thanks, all good.\nOn Monday Sam wrote:\n> Can you confirm?";
    expect(sortByRules({ ...base, text }).lane).toBe("read");
  });
});

describe("search input", () => {
  it("separates filters from words", () => {
    expect(
      parseQuery('from:maya label:"Big launch" has:attachment after:2026-12-01 budget plan'),
    ).toEqual({
      text: "budget plan",
      from: "maya",
      label: "Big launch",
      hasAttachment: true,
      after: new Date("2026-12-01T00:00:00Z"),
    });
  });
  it("treats unknown or broken filters as words", () => {
    expect(parseQuery("before:soon re:hello")).toEqual({ text: "before:soon re:hello" });
  });
  it("keeps the useful words of a question", () => {
    expect(searchTerms("When is my flight to Lisbon?")).toBe("flight lisbon");
  });
});

it("turns HTML into text without styles, scripts or tags", () => {
  expect(
    htmlToText("<style>p{}</style><p>Hi &amp; bye</p><ul><li>One</li></ul><script>x</script>"),
  ).toBe("Hi & bye\n\n- One");
});
