import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { firstObject, tolerant } from "./model";
import { compileRule, ruleSender } from "./prepare";

const senders = [
  { name: "The Weekly Build", address: "hello@weeklybuild.example" },
  { name: "Maya Chen", address: "maya@northwind.example" },
  { name: "Codeyard", address: "notifications@codeyard.example" },
];
const sender = (text: string, said: string | null) => ruleSender(text, said, senders);

describe("the sender of a rule", () => {
  it("is kept when the rule names them", () => {
    expect(sender("Star everything from Maya", "maya@northwind.example")).toBe(
      "maya@northwind.example",
    );
    expect(sender("Mark mail from the Weekly Build done", "hello@weeklybuild.example")).toBe(
      "hello@weeklybuild.example",
    );
    expect(sender("Label northwind as work", "<maya@northwind.example>")).toBe(
      "maya@northwind.example",
    );
    expect(sender("Star maya@northwind.example", "maya@northwind.example")).toBe(
      "maya@northwind.example",
    );
  });

  it("is dropped when a model only guessed", () => {
    expect(sender("Mark build notices done", "hello@weeklybuild.example")).toBeNull();
    expect(sender("Star everything from Maya", "someone@else.example")).toBeNull();
    expect(sender("Star everything from Maya", null)).toBeNull();
  });

  it("is dropped when several addresses fit, so none is missed", () => {
    const two = [...senders, { name: "Maya Chen", address: "maya.chen@home.example" }];
    expect(ruleSender("Star mail from Maya", "maya@northwind.example", two)).toBeNull();
    expect(ruleSender("Star maya@northwind.example", "maya@northwind.example", two)).toBe(
      "maya@northwind.example",
    );
  });

  it("is dropped when there is an exception, which only reading can judge", () => {
    for (const text of [
      "Mark mail from Codeyard done unless a build failed",
      "Star mail from Codeyard only for releases",
      "Mark Codeyard done, except security news",
    ])
      expect(sender(text, "notifications@codeyard.example"), text).toBeNull();
  });
});

describe("what a rule does", () => {
  const compile = async (text: string, answer: object, times = 1) => {
    const said = { understood: true, problem: null, sender: null, markDone: false, lane: null };
    const model = new MockLanguageModelV4({
      doGenerate: {
        // Each object as a part of its own, the way Qwen on Bedrock sends them.
        content: Array.from({ length: times }, () => ({
          type: "text" as const,
          text: JSON.stringify({ ...said, star: false, label: null, ...answer }),
        })),
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      },
    });
    return (await compileRule(tolerant(model), text, senders)).action;
  };

  it("is still understood when a model says it twice", async () => {
    expect(await compile("Star mail from Priya", { star: true }, 2)).toEqual({ starred: true });
    expect(firstObject('Here: {"a":"} \\" {","b":{"c":1}} and {"d":2}')).toBe(
      '{"a":"} \\" {","b":{"c":1}}',
    );
    expect(firstObject("[1, 2]")).toBe("[1, 2]");
  });

  it("moves mail only when that was asked", async () => {
    const both = { label: "money", lane: "rest" };
    expect(await compile("Label invoices as money", both)).toEqual({ label: "money" });
    expect(await compile("Label invoices as money and move them to Rest", both)).toEqual(both);
    expect(await compile("Newsletters are not important", { lane: "rest" })).toEqual({
      lane: "rest",
    });
  });
});
