import { afterAll, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
    GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret",
    GOOGLE_REDIRECT_URI: "http://localhost:3000/api/older/callback",
  });
});

import { app } from "../app";
import { openEmbedded, useDatabase } from "../db";

const handle = openEmbedded();
await handle.migrate();
useDatabase(handle);
const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
  return handle.close();
});

it("uses another redirect address from start to finish", async () => {
  const start = await app.request("/api/auth/sign-in/social", {
    method: "POST",
    headers: { Origin: "http://localhost:3000", "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "google", callbackURL: "/connect" }),
  });
  const asked = new URL(((await start.json()) as { url: string }).url).searchParams;
  expect(asked.get("redirect_uri")).toBe("http://localhost:3000/api/older/callback");

  // Google compares this address again when the code is exchanged.
  let exchanged = "";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    exchanged = input instanceof Request ? await input.text() : String(init?.body);
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }) as typeof fetch;
  const cookie = start.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const back = await app.request(
    `/api/older/callback?code=abc&state=${encodeURIComponent(asked.get("state") ?? "")}`,
    { headers: { Cookie: cookie } },
  );
  expect(back.status).toBe(302);
  expect(new URLSearchParams(exchanged).get("redirect_uri")).toBe(
    "http://localhost:3000/api/older/callback",
  );
  expect((await app.request("/api/some/other")).status).toBe(404);
});
