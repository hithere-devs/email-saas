import { parentPort, workerData } from "node:worker_threads";
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from "quickjs-emscripten";

/*
 * The inside of the sandbox. It runs in a thread of its own, so code that never ends or eats all
 * memory can be cut off without holding up the server. It only imports the engine, and asks the
 * server for every web request.
 */

type Job = { code: string; input: unknown; web: boolean };
type Init = { method?: string; headers?: Record<string, string>; body?: string };
type Answer = { status: number; text: string };

const MEMORY = 32 * 1024 * 1024;
const RUNNING_TIME = 1000;
const MAX_OUTPUT = 200_000;

class CodeProblem extends Error {}

const port = parentPort;
if (!port) throw new Error("This file only runs as a worker.");
const pending = new Map<number, (answer: Answer | null) => void>();
port.on("message", ({ id, answer }: { id: number; answer: Answer | null }) => {
  pending.get(id)?.(answer);
  pending.delete(id);
});
let asked = 0;
const request = (url: string, init: Init) =>
  new Promise<Answer>((resolve, reject) => {
    const id = ++asked;
    pending.set(id, (answer) => (answer ? resolve(answer) : reject(new Error("refused"))));
    port.postMessage({ id, url, init });
  });

async function run({ code, input, web }: Job): Promise<string> {
  const engine = await getQuickJS();
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(MEMORY);
  runtime.setMaxStackSize(512 * 1024);
  // Waiting for an answer from the web does not count, so only a busy loop runs out of time.
  let sliceEnds = Date.now() + RUNNING_TIME;
  runtime.setInterruptHandler(() => Date.now() > sliceEnds);
  const vm = runtime.newContext();
  const open = new Set<Promise<unknown>>();
  const slice = <T>(run: () => T) => {
    sliceEnds = Date.now() + RUNNING_TIME;
    return run();
  };
  try {
    if (web) addFetch(vm, open, () => slice(() => runtime.executePendingJobs()));

    const source = `(async (input) => {\n${code}\n})(${JSON.stringify(input ?? null)}).then(
      (value) => JSON.stringify({ value: value === undefined ? null : value }),
      (error) => JSON.stringify({ error: String((error && error.message) || error) }))`;
    const started = slice(() => vm.evalCode(source, "tool.js"));
    if (started.error) throw problem(vm, started.error);
    using promise = started.value;
    for (;;) {
      const jobs = slice(() => runtime.executePendingJobs());
      if (jobs.error) throw problem(vm, jobs.error);
      const state = vm.getPromiseState(promise);
      if (state.type === "fulfilled") {
        using value = state.value;
        const result = JSON.parse(vm.getString(value)) as { value?: unknown; error?: string };
        if (result.error !== undefined) throw new CodeProblem(inWords(result.error));
        const text = typeof result.value === "string" ? result.value : JSON.stringify(result.value);
        return text.slice(0, MAX_OUTPUT);
      }
      if (state.type === "rejected") throw problem(vm, state.error);
      if (!open.size) throw new CodeProblem("The code waits for something that never happens.");
      await Promise.race(open);
    }
  } finally {
    // Late answers must not reach an engine that is gone.
    await Promise.allSettled(open);
    vm.dispose();
    runtime.dispose();
  }
}

const inWords = (message: string) =>
  message === "interrupted" ? "The code ran too long." : message;

function problem(vm: QuickJSContext, handle: QuickJSHandle) {
  using error = handle;
  const told = vm.dump(error) as { message?: string } | string;
  const message = typeof told === "string" ? told : (told?.message ?? "The code stopped.");
  return new CodeProblem(inWords(message));
}

function addFetch(vm: QuickJSContext, open: Set<Promise<unknown>>, resume: () => void) {
  using fetcher = vm.newFunction("fetch", (url, init) => {
    const answer = vm.newPromise();
    const settle = (kind: "resolve" | "reject", text: string) => {
      using value = vm.newString(text);
      answer[kind](value);
      answer.dispose();
      resume();
    };
    const work = (async () => request(vm.getString(url), (init && vm.dump(init)) ?? {}))()
      .then((r) => settle("resolve", JSON.stringify(r)))
      .catch(() => settle("reject", "The request failed, or that address is not approved."))
      .finally(() => open.delete(work));
    open.add(work);
    return answer.handle;
  });
  vm.setProp(vm.global, "__fetch", fetcher);
  // The answer looks like the real thing for the parts tools need.
  const made = vm.evalCode(`globalThis.fetch = async (url, init) => {
    const r = JSON.parse(await __fetch(String(url), init));
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.text, json: async () => JSON.parse(r.text) };
  };`);
  if (made.error) throw problem(vm, made.error);
  made.value.dispose();
}

run(workerData as Job).then(
  (result) => port.postMessage({ result }),
  (error: Error) => port.postMessage({ problem: error.message }),
);
