import { describe, expect, it } from "vitest";
import { htmlToText, tidyText } from "./html";
import { parseQuery } from "./query";
import { isAutomatedAddress, sortByRules } from "./rules";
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
  it("believes headers that say a program wrote it", () => {
    const notice = { ...base, text: "Was this you?", automated: true };
    expect(sortByRules(notice)).toEqual({ lane: "read", ask: null });
    expect(sortByRules({ ...notice, unsubscribeUrl: "https://x.example" }).lane).toBe("rest");
  });
  it("knows department and program addresses from people", () => {
    for (const name of [
      "info",
      "accounts",
      "account-update",
      "security",
      "verify",
      "service",
      "mailer-daemon",
      "no_reply",
      "noreply2",
      "donotreply",
      "jobs-noreply",
      "calendar-notification",
      "Notifications+abc",
    ])
      expect(isAutomatedAddress(`${name}@x.example`), name).toBe(true);
    for (const name of [
      "maya",
      "norman.mailer",
      "robert.service",
      "infante",
      "securo.b",
      "accountant.jo",
      "teamo",
      "reply.to.ana",
    ])
      expect(isAutomatedAddress(`${name}@x.example`), name).toBe(false);
    expect(isAutomatedAddress("maya@my-notifications.example")).toBe(false);
  });
  it("never waits for the user themselves", () => {
    const note = { ...base, from: me, outgoing: true, text: "Can you check the lease?" };
    expect(sortByRules({ ...note, to: [{ name: "", address: "SAM@rivera.example" }] })).toEqual({
      lane: "read",
      ask: null,
    });
    expect(sortByRules({ ...note, to: [me], cc: [maya] })).toEqual({
      lane: "waiting",
      ask: "Waiting on Maya",
    });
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

describe("text from designed mail", () => {
  it("has no gaps, indentation or invisible padding", () => {
    const padding = "&zwnj;&nbsp;&#847;&#8199;&shy;".repeat(40);
    expect(
      htmlToText(`<!-- a > b -->
        <div style="display:none">New sign-in${padding}</div>
        <table><tr><td>&nbsp;</td></tr><tr><td>
              <p>   We saw a new sign-in.  </p>
              <p>&nbsp;</p><p>\u200b</p>
              <br><br>

              <p>Was this you?</p>
        </td></tr></table>`),
    ).toBe("New sign-in\n\nWe saw a new sign-in.\n\nWas this you?");
  });
  it("keeps rows of a table and items of a list on their own lines", () => {
    expect(
      htmlToText(`<table>
        <tr>
          <td>Flight</td>
          <td>
            SK 482
          </td>
        </tr>
        <tr><td>Bags</td><td>One</td></tr>
      </table>
      <ul>
        <li>
          <p>Passport</p>
        </li>
        <li>Charger</li>
      </ul>`),
    ).toBe("Flight  SK 482\n\nBags  One\n\n- Passport\n\n- Charger");
  });
  it("keeps joiners that belong to words and emoji", () => {
    const words = "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u{1f469}\u200d\u{1f4bb}";
    expect(tidyText(`${words}\u200c\u200c \u200d`)).toBe(words);
  });
  it("survives odd character codes", () => {
    expect(htmlToText("a&#0;b&#xD800;c&#9999999;d&#8364;&constructor;")).toBe(
      "abcd\u20ac&constructor;",
    );
  });
});
