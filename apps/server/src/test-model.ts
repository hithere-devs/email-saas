import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** A stand-in model that gives fixed answers in order, and remembers what it was asked. */
export function fakeModel(answers: (unknown | (() => unknown | Promise<unknown>))[]) {
  const asked: string[] = [];
  let turn = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      asked.push(JSON.stringify(options.prompt));
      const next = answers[Math.min(turn++, answers.length - 1)];
      // Like a real request, it stops when told to.
      const stopped = new Promise<never>((_, reject) => {
        options.abortSignal?.addEventListener("abort", () => reject(options.abortSignal?.reason));
      });
      const answer = typeof next === "function" ? await Promise.race([next(), stopped]) : next;
      return {
        content: [
          { type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  return { model, asked };
}

type Step = { text: string } | { tool: string; input: unknown };

/** A stand-in model that streams one step per turn: a tool call or some text. */
export function fakeAgent(steps: Step[], problems: (email: string) => object[] = () => []) {
  const asked: string[] = [];
  let turn = 0;
  const model = new MockLanguageModelV4({
    // The second reader, who finds nothing wrong unless a test says so.
    doGenerate: async (options) => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({ problems: problems(JSON.stringify(options.prompt.at(-1))) }),
        },
      ],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
    doStream: async (options) => {
      asked.push(JSON.stringify(options.prompt));
      const step = steps[turn++] ?? { text: "Ready." };
      const chunks =
        "tool" in step
          ? [
              {
                type: "tool-call" as const,
                toolCallId: `call-${turn}`,
                toolName: step.tool,
                input: JSON.stringify(step.input),
              },
            ]
          : [
              { type: "text-start" as const, id: "t" },
              { type: "text-delta" as const, id: "t", delta: step.text },
              { type: "text-end" as const, id: "t" },
            ];
      return {
        stream: simulateReadableStream({
          chunks: [
            ...chunks,
            {
              type: "finish" as const,
              finishReason: {
                unified: "tool" in step ? ("tool-calls" as const) : ("stop" as const),
                raw: undefined,
              },
              usage,
            },
          ],
        }),
      };
    },
  });
  return { model, asked };
}
