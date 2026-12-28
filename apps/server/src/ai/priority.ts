import { env } from "../env";

/*
 * A model on your own machine does one thing at a time. When a person asks for something,
 * background reading steps aside and carries on afterwards. Cloud models can do both at once.
 */

const local =
  /^(localhost|127\.|\[?::1|host\.docker\.internal|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.local$/;

export function oneAtATime(baseUrl = env().AI_BASE_URL) {
  return Boolean(baseUrl && local.test(new URL(baseUrl).hostname));
}

let waiting = 0;
let background: AbortController | null = null;

export const someoneIsWaiting = () => waiting > 0;

/** Runs something a person is waiting for. */
export async function forPerson<T>(run: () => Promise<T>, exclusive = oneAtATime()) {
  if (!exclusive) return run();
  waiting++;
  background?.abort();
  try {
    return await run();
  } finally {
    waiting--;
  }
}

/** Runs background work that gives way as soon as a person needs the model. */
export async function inBackground<T>(run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  background = controller;
  try {
    return await run(controller.signal);
  } finally {
    if (background === controller) background = null;
  }
}
