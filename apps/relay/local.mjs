// Runs the relay on this computer, for trying it out. Hits are kept in memory only.
// Usage: RELAY_SECRET=... node apps/relay/local.mjs [port]
import { createServer } from "node:http";
import { createRequire } from "node:module";

const { createRelay } = createRequire(import.meta.url)("./index.cjs");

export function memory() {
  const hits = new Map();
  return {
    add: async (id, hit) => void hits.set(id, hit),
    list: async (after, before, limit) =>
      [...hits]
        .filter(([id]) => id > after && id < before)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, limit)
        .map(([id, hit]) => ({ id, ...hit })),
  };
}
export const serve = (options) => {
  const relay = createRelay(options);
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://relay");
    const { status, headers, body, base64 } = await relay({
      method: request.method,
      path: url.pathname,
      query: url.searchParams,
      headers: request.headers,
    });
    response.writeHead(status, headers).end(base64 ? Buffer.from(body, "base64") : body);
  });
};

if (process.argv[1] === import.meta.filename) {
  const port = Number(process.argv[2] ?? 4900);
  serve({ secret: process.env.RELAY_SECRET, store: memory() }).listen(port, () =>
    console.log(`Relay ready on port ${port}`),
  );
}
