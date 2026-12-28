import { Worker } from "node:worker_threads";
import { guardedFetch } from "guarded-fetch";
import { firstPart } from "./web";

/*
 * Runs code the agent wrote, inside a separate JavaScript engine in a thread of its own. It has no
 * files, no network and nothing of this server. The one door is `fetch`, and it only opens to the
 * hosts a person approved.
 */

const TOTAL_TIME = 30_000;
/** Without a word from the web to wait for, code has no reason to take longer. */
const ALONE_TIME = 6000;
const MAX_REQUESTS = 20;

export class CodeProblem extends Error {}
type Init = { method?: string; headers?: Record<string, string>; body?: string };
type Fetch = (
  url: string,
  init: Init,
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
const inside = new URL(
  import.meta.url.endsWith(".ts") ? "./sandbox-worker.ts" : "./agent/sandbox-worker.mjs",
  import.meta.url,
);
type Message =
  | { id: number; url: string; init: Init }
  | { result: string; id?: undefined; problem?: undefined }
  | { problem: string; id?: undefined; result?: undefined };

/** `code` is the body of an async function that gets `input` and returns something JSON can hold. */
export function runCode(
  code: string,
  input: unknown,
  { hosts = [], request = onlyTo }: { hosts?: string[]; request?: Fetch } = {},
): Promise<string> {
  const worker = new Worker(inside, {
    workerData: { code, input: input ?? null, web: hosts.length > 0 },
    // Nothing of this server's settings goes along.
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  let requests = 0;
  let timer: NodeJS.Timeout | undefined;
  return new Promise<string>((resolve, reject) => {
    const late = () => reject(new CodeProblem("The code ran too long."));
    timer = setTimeout(late, hosts.length ? TOTAL_TIME : ALONE_TIME);
    worker.on("message", async (message: Message) => {
      if (message.id === undefined) {
        if (message.problem === undefined) resolve(message.result);
        else reject(new CodeProblem(message.problem));
        return;
      }
      const { id, url, init } = message;
      const answer =
        ++requests > MAX_REQUESTS ? null : await request(url, init, hosts).catch(() => null);
      worker.postMessage({ id, answer });
    });
    worker.on("error", () => reject(new CodeProblem("The code stopped with an error.")));
    worker.on("exit", () => reject(new CodeProblem("The code stopped.")));
  }).finally(() => {
    clearTimeout(timer);
    void worker.terminate();
  });
}
