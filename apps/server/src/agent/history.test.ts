import type { ModelMessage } from "ai";
import { expect, it } from "vitest";
import { openCalls, renameCalls, withoutMarks } from "./history";

it("takes out the marks some models leave in their text", () => {
  expect(withoutMarks("Now the list.\n\n<\uff5cDSML\uff5cfunction_calls")).toBe("Now the list.");
  expect(withoutMarks("<\uff5cDSML\uff5cfunction_calls\n<\uff5cDSML\uff5cinvoke name=")).toBe("");
  expect(withoutMarks("Done.<\uff5cend\u2581of\u2581sentence\uff5c>")).toBe("Done.");
  expect(withoutMarks("Is 3 < 5 | yes")).toBe("Is 3 < 5 | yes");
});

it("gives calls names of their own, and never keeps an empty text", () => {
  const call = { type: "tool-call", toolCallId: "call_0", toolName: "plan", input: {} };
  const messages = [
    {
      role: "assistant",
      content: [{ type: "text", text: "<\uff5cDSML\uff5cfunction_calls" }, call],
    },
  ] as ModelMessage[];
  const { messages: renamed, rename } = renameCalls(messages, 3);
  expect(renamed).toEqual([{ role: "assistant", content: [{ ...call, toolCallId: "s3c1" }] }]);
  expect(rename("call_0")).toBe("s3c1");
  expect(openCalls(renamed)).toEqual([{ toolCallId: "s3c1", toolName: "plan" }]);
});
