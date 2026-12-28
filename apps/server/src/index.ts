import { serve } from "@hono/node-server";
import { app } from "./app";
import { getAuth } from "./auth";
import { database, usesEmbeddedDatabase } from "./db";
import { env, isProduction } from "./env";
import { startWorker } from "./worker";

// The embedded database is only used in development, so it keeps itself up to date.
if (usesEmbeddedDatabase()) await database().migrate();
// Fails now, with a clear message, if a required setting is missing.
getAuth();

const stopWorker = startWorker();
const server = serve(
  { fetch: app.fetch, port: env().PORT, hostname: isProduction ? "0.0.0.0" : "localhost" },
  ({ port }) => console.log(`API ready on port ${port}`),
);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  await stopWorker();
  await database().close();
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
