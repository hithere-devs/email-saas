import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
    SAMPLE_MAILBOX: "1",
    AI_BASE_URL: "",
    AI_MODEL: "",
  });
});

import superjson from "superjson";
import { app } from "./app";
import { openEmbedded, useDatabase } from "./db";

const handle = openEmbedded();
const origin = "http://localhost:3000";

beforeAll(async () => {
  await handle.migrate();
  useDatabase(handle);
});
afterAll(() => handle.close());

async function signUp(name: string) {
  const response = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ name, email: `${name}@test.example`, password: "a-long-test-password" }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const call = async (path: string, input?: unknown, method = "GET") => {
    const body = JSON.stringify(superjson.serialize(input));
    const response = await app.request(
      `/api/trpc/${path}${method === "GET" ? `?input=${encodeURIComponent(body)}` : ""}`,
      {
        method,
        headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
        body: method === "POST" ? body : undefined,
      },
    );
    const json = (await response.json()) as { result?: { data: never } };
    return {
      status: response.status,
      raw: JSON.stringify(json),
      // biome-ignore lint/suspicious/noExplicitAny: responses vary by call
      data: json.result ? (superjson.deserialize(json.result.data) as any) : null,
    };
  };
  return { cookie, call };
}

describe("signed out", () => {
  it("can see only the welcome information", async () => {
    expect((await app.request("/api/trpc/welcome")).status).toBe(200);
    for (const path of [
      "mailboxes",
      "counts",
      "outgoing",
      "contacts",
      "server",
      "today",
      "autopilot",
    ])
      expect((await app.request(`/api/trpc/${path}`)).status, path).toBe(401);
    const post = {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: "{}",
    };
    for (const path of ["/api/draft", "/api/files"])
      expect((await app.request(path, post)).status, path).toBe(401);
  });
});

describe("two people on one server", () => {
  it("cannot read, change or remove each other's mail", async () => {
    const sam = await signUp("sam");
    const eve = await signUp("eve");
    await sam.call("addSampleMailbox", undefined, "POST");

    const box = (await sam.call("mailboxes")).data[0];
    const { threads } = (await sam.call("threads", { view: "reply" })).data;
    const id = threads[0].id;

    expect((await eve.call("mailboxes")).data).toEqual([]);
    expect((await eve.call("threads", { view: "reply" })).data.threads).toEqual([]);
    expect((await eve.call("thread", { id })).status).toBe(404);
    expect((await eve.call("search", { query: "launch" })).data).toEqual([]);
    expect((await eve.call("removeMailbox", { id: box.id }, "POST")).status).toBe(404);
    const setting = { id: box.id, archiveOnDone: true };
    expect((await eve.call("updateMailbox", setting, "POST")).status).toBe(404);
    expect((await sam.call("mailboxes")).data).toMatchObject([{ archiveOnDone: false }]);
    expect((await sam.call("updateMailbox", setting, "POST")).status).toBe(200);
    expect((await sam.call("mailboxes")).data).toMatchObject([{ archiveOnDone: true }]);
    await eve.call("updateThreads", { ids: [id], patch: { status: "trash" } }, "POST");

    const rule = (
      await sam.call(
        "saveRule",
        { text: "Star it", fromAddress: null, action: { starred: true }, applyTo: [] },
        "POST",
      )
    ).data;
    expect((await eve.call("deleteRule", { id: rule.id }, "POST")).status).toBe(404);
    expect((await eve.call("updateRule", { id: rule.id, enabled: false }, "POST")).status).toBe(
      404,
    );
    expect((await eve.call("answer", { threadId: id, text: "Hi" }, "POST")).status).toBe(404);
    expect((await eve.call("today")).data.decisions).toEqual([]);
    expect((await sam.call("autopilot")).data.rules).toMatchObject([{ enabled: true }]);

    expect((await sam.call("thread", { id })).data.status).toBe("inbox");
    expect((await sam.call("mailboxes")).data).toHaveLength(1);
  });

  it("never sends session secrets or password hashes to the browser", async () => {
    const user = await signUp("ana");
    await user.call("addSampleMailbox", undefined, "POST");
    for (const path of ["mailboxes", "server", "outgoing", "contacts"])
      expect((await user.call(path)).raw).not.toMatch(/token|password|secret/i);
  });
});

it("gives files back only as downloads that can't run anything", async () => {
  const { cookie } = await signUp("mia");
  const body = new FormData();
  body.set("file", new File(["<script>alert(1)</script>"], "page.html", { type: "text/html" }));
  const headers = { Cookie: cookie, Origin: origin };
  const saved = await app.request("/api/files", { method: "POST", headers, body });
  const { id } = (await saved.json()) as { id: string };
  const file = await app.request(`/api/files/${id}`, { headers });
  expect(file.headers.get("content-type")).toBe("application/octet-stream");
  expect(file.headers.get("content-disposition")).toMatch(/^attachment/);
  expect(file.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(file.headers.get("x-content-type-options")).toBe("nosniff");
});

it("refuses form posts from other sites", async () => {
  const response = await app.request("/api/draft", {
    method: "POST",
    headers: { Origin: "https://evil.example", "Content-Type": "text/plain" },
    body: "{}",
  });
  expect(response.status).toBe(403);
});

describe("tracking links", () => {
  it("always returns the image and never redirects somewhere unknown", async () => {
    const image = await app.request("/t/unknown/open.gif");
    expect(image.headers.get("content-type")).toBe("image/gif");
    // Otherwise mail that is read in a browser may not load it, and the open is never counted.
    expect(image.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect((await app.request("/t/unknown/0")).status).toBe(404);
    expect((await app.request("/t/unknown/https:%2F%2Fevil.example")).status).toBe(404);
  });
});
