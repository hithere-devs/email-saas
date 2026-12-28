import { Worker } from "node:worker_threads";
import { type Limits, type Reading, ReadProblem } from "./read";

const TIME = 45_000;
const MEMORY_MB = 384;
/** Two files at once, so a person never waits behind a large file that is read by itself. */
const AT_ONCE = 2;

const inside = new URL(
  import.meta.url.endsWith(".ts") ? "./read-worker.ts" : "./features/documents/read-worker.mjs",
  import.meta.url,
);

let running = 0;
const queue: { start: () => void; person: boolean }[] = [];
async function turn(person: boolean) {
  // One place is always kept for a person.
  const most = person ? AT_ONCE : AT_ONCE - 1;
  if (running >= most) await new Promise<void>((start) => queue.push({ start, person }));
  running++;
}
function next() {
  running--;
  const index = queue.findIndex((waiting) => waiting.person || running < AT_ONCE - 1);
  if (index >= 0) queue.splice(index, 1)[0]?.start();
}

/** Reads a file in a thread of its own, with a limit on time and memory. */
export async function readSafely(
  file: { name: string; mimeType: string; data: Uint8Array },
  limits: Limits,
  { person = true, time = TIME }: { person?: boolean; time?: number } = {},
): Promise<Reading> {
  await turn(person);
  // A copy that can be handed over, because the original may be a slice of something larger.
  const data = new Uint8Array(file.data);
  const worker = new Worker(inside, {
    workerData: { name: file.name, mimeType: file.mimeType, data, limits },
    transferList: [data.buffer as ArrayBuffer],
    // Nothing of this server's settings goes along.
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
    stdout: true,
    stderr: true,
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Reading>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new ReadProblem("This file takes too long to read, so it was stopped.")),
        time,
      );
      worker.on("message", ({ reading, problem }: { reading?: Reading; problem?: string }) =>
        reading ? resolve(reading) : reject(new ReadProblem(problem)),
      );
      worker.on("error", (error: NodeJS.ErrnoException) => {
        const full = error.code === "ERR_WORKER_OUT_OF_MEMORY";
        if (!full) console.error("Reading a file stopped with an error:", error);
        reject(
          new ReadProblem(
            full ? "This file is too large inside to be read safely." : "This file can't be read.",
          ),
        );
      });
      worker.on("exit", () => reject(new ReadProblem("This file can't be read.")));
    });
  } finally {
    clearTimeout(timer);
    void worker.terminate();
    next();
  }
}
