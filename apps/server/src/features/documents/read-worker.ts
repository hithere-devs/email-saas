import { parentPort, workerData } from "node:worker_threads";
import { type Limits, ReadProblem, readDocument } from "./read.ts";

/*
 * The thread that reads one file from a stranger. It can be cut off at any moment without holding up
 * the server. Reading never needs the web, so the ways to it are closed first.
 */

const port = parentPort;
if (!port) throw new Error("This file only runs as a worker.");
const closed = () => Promise.reject(new Error("Reading a file never uses the web."));
Object.assign(globalThis, { fetch: closed, WebSocket: undefined, EventSource: undefined });

const { limits, ...file } = workerData as {
  name: string;
  mimeType: string;
  data: Uint8Array;
  limits: Limits;
};
readDocument(file, limits).then(
  (reading) => port.postMessage({ reading }),
  (error: unknown) =>
    port.postMessage({
      problem:
        error instanceof ReadProblem ? error.message : "This file is damaged and can't be read.",
    }),
);
