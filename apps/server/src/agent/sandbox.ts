import { guardedFetch } from "guarded-fetch";
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from "quickjs-emscripten";
import { firstPart } from "./web";

/*
 * Runs code the agent wrote, inside a separate JavaScript engine. It has no files, no network and
 * nothing of this server. The one door is `fetch`, and it only opens to the hosts a person approved.
 */

const MEMORY = 32 * 1024 * 1024;
const RUNNING_TIME = 1000;
const TOTAL_TIME = 30_000;
const MAX_OUTPUT = 200_000;
const MAX_REQUESTS = 20;

export class CodeProblem extends Error {}
type Fetch = (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  hosts: string[],
) => Promise<{ status: number; text: string }>;

const onlyTo: Fetch = async (url, { method, headers, body }, hosts) => {
  const response = await guardedFetch(url, {
    method,
    headers,
    body,
    allowedHosts: hosts,
    timeoutMs: 15_000,
  });
  return { status: response.status, text: await firstPart(response, 1_000_000) };
};

/** `code` is the body of an async function that gets `input` and returns something JSON can hold. */
export async function runCode(
  code: string,
  input: unknown,
  { hosts = [], request = onlyTo }: { hosts?: string[]; request?: Fetch } = {},
): Promise<string> {
  const engine = await getQuickJS();
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(MEMORY);
  runtime.setMaxStackSize(512 * 1024);
  // Waiting for an answer from the web does not count, so only a busy loop runs out of time.
  let sliceEnds = Date.now() + RUNNING_TIME;
  runtime.setInterruptHandler(() => Date.now() > sliceEnds);
  const vm = runtime.newContext();
  const open = new Set<Promise<unknown>>();
  let requests = 0;
  const slice = <T>(run: () => T) => {
    sliceEnds = Date.now() + RUNNING_TIME;
    return run();
  };
  try {
    if (hosts.length)
      addFetch(
        vm,
        open,
        (url, init) => {
          if (++requests > MAX_REQUESTS) throw new Error("Too many requests.");
          return request(url, init, hosts);
        },
        () => slice(() => runtime.executePendingJobs()),
      );

    const source = `(async (input) => {\n${code}\n})(${JSON.stringify(input ?? null)}).then(
      (value) => JSON.stringify({ value: value === undefined ? null : value }),
      (error) => JSON.stringify({ error: String((error && error.message) || error) }))`;
    const started = slice(() => vm.evalCode(source, "tool.js"));
    if (started.error) throw problem(vm, started.error);
    using promise = started.value;
    const deadline = Date.now() + TOTAL_TIME;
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
      const left = deadline - Date.now();
      if (left <= 0) throw new CodeProblem("The code took longer than 30 seconds.");
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        ...open,
        new Promise((resolve) => {
          timer = setTimeout(resolve, left);
        }),
      ]);
      clearTimeout(timer);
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

function addFetch(
  vm: QuickJSContext,
  open: Set<Promise<unknown>>,
  request: (url: string, init: Parameters<Fetch>[1]) => ReturnType<Fetch>,
  resume: () => void,
) {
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
