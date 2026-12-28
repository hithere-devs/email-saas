import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openEmbedded } from "../db";
import { mailbox, relay, tracking, trackingEvent, user } from "../db/schema";
import { readRelay, trackingWay } from "./relay";
import { startTracking } from "./tracking";

const { createRelay } = createRequire(import.meta.url)("../../../relay/index.cjs");
// @ts-expect-error a plain script without types
const { memory, serve } = await import("../../../relay/local.mjs");

const handle = openEmbedded();
const { db } = handle;
const secret = "s".repeat(40);
let clock = Date.now();
const store = memory();
const server = serve({ secret, store, now: () => clock });
let url = "";
const reader = "Mozilla/5.0 (Macintosh) Safari/605";
const visit = (path: string, agent = reader, method = "GET") =>
  fetch(path, { method, headers: { "user-agent": agent }, redirect: "manual" });
const later = (ms = 60_000) => {
  clock += ms;
};

beforeAll(async () => {
  await handle.migrate();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  await db.insert(user).values({ id: "sam", name: "Sam", email: "sam@test.example" });
  await db.insert(mailbox).values({
    id: "box",
    userId: "sam",
    provider: "sample",
    address: "sam@x.example",
    name: "Sam",
  });
});
afterAll(async () => {
  server.close();
  await handle.close();
});
beforeEach(async () => {
  // Each test starts after everything from the one before has been read.
  clock = Math.max(clock, Date.now()) + 60_000;
  await readRelay(db, { url, secret });
  await db.delete(tracking);
});

const mail = async () => {
  const body = '<p><a href="https://a.example/?x=1&amp;y=2">Plan</a></p>';
  const { token, html } = await startTracking(db, "box", body, { url, secret });
  const [link = "", picture = ""] = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) =>
    (m[1] ?? "").replaceAll("&amp;", "&"),
  );
  return { token, link, picture };
};
const row = async (token: string) =>
  (await db.select().from(tracking).where(eq(tracking.token, token)))[0];

describe("the tracking relay", () => {
  it("shows the picture, sends people on, and hands over what it saw exactly once", async () => {
    const { token, link, picture } = await mail();
    later();
    const seen = await visit(picture);
    expect(seen.headers.get("content-type")).toBe("image/gif");
    expect((await seen.arrayBuffer()).byteLength).toBeGreaterThan(40);
    later();
    const clicked = await visit(link);
    expect(clicked.status).toBe(302);
    expect(clicked.headers.get("location")).toBe("https://a.example/?x=1&y=2");
    // The newest seconds may still be out of order, so they wait.
    expect(await readRelay(db, { url, secret })).toBe(1);
    later(10_000);
    expect(await readRelay(db, { url, secret })).toBe(1);
    expect(await readRelay(db, { url, secret })).toBe(0);
    expect(await row(token)).toMatchObject({ opens: 1, links: [{ clicks: 1 }] });
    // The time is when it happened, and not when it was fetched.
    const [event] = await db.select().from(trackingEvent).orderBy(trackingEvent.id);
    expect(Math.abs((event?.at.getTime() ?? 0) - (clock - 70_000))).toBeLessThan(2000);
  });

  it("sends nobody to an address that was not in a sent email", async () => {
    const { link, token } = await mail();
    const other = Buffer.from("https://evil.example/").toString("base64url");
    const swapped = link.replace(/u=[^&]+/, `u=${other}`);
    const script = link.replace(
      /u=[^&]+/,
      `u=${Buffer.from("javascript:alert(1)").toString("base64url")}`,
    );
    for (const path of [
      swapped,
      script,
      link.replace(/&s=.*/, ""),
      link.replace(`${token}/0`, `${token}/1`),
      `${url}t/${token}/0`,
    ])
      expect((await visit(path)).status, path).toBe(404);
  });

  it("keeps nothing it was not meant to: made up codes, HEAD requests, other paths", async () => {
    const { picture, token } = await mail();
    later();
    await visit(picture.replace(token, "A".repeat(32)));
    await visit(picture, reader, "HEAD");
    await visit(`${url}t/short/open.gif`);
    await visit(url);
    later();
    expect(await readRelay(db, { url, secret })).toBe(0);
  });

  it("gives its hits only to the owner", async () => {
    expect((await visit(`${url}hits`)).status).toBe(401);
    expect(await readRelay(db, { url, secret: "x".repeat(40) })).toBe(0);
    expect(await trackingWay(db)).toMatchObject({ relay: false });
    expect((await db.select().from(relay))[0]?.problem).toContain("401");
    await readRelay(db, { url, secret });
    expect((await db.select().from(relay))[0]).toMatchObject({ problem: null });
    expect(() => createRelay({ secret: "short", store })).toThrow("32");
  });

  it("still answers when it cannot keep a hit, and reads long lists in parts", async () => {
    const { picture, token } = await mail();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = createRelay({
      secret,
      store: {
        add: async () => {
          throw new Error("full");
        },
      },
    });
    const answer = await broken({
      method: "GET",
      path: `/t/${token}/open.gif`,
      headers: {},
      query: new URLSearchParams(),
    });
    expect(answer.status).toBe(200);
    for (let i = 0; i < 520; i++) {
      later(1000);
      await store.add(`${String(clock).padStart(15, "0")}-${i}`, {
        token,
        link: null,
        at: clock,
        agent: reader,
      });
    }
    later();
    expect(picture).toContain(token);
    expect(await readRelay(db, { url, secret })).toBe(520);
    expect((await row(token))?.opens).toBe(520);
  });
});

it("speaks the languages of Lambda and DynamoDB", async () => {
  // Stands in for the package that is only there on AWS.
  const items = new Map<string, Record<string, { S?: string; N?: string }>>();
  class Command {
    constructor(readonly input: Record<string, never>) {}
  }
  class Put extends Command {}
  class Query extends Command {}
  const sdk = {
    PutItemCommand: Put,
    QueryCommand: Query,
    DynamoDBClient: class {
      async send(command: Command) {
        const { Item, ExpressionAttributeValues: v } = command.input as Record<
          string,
          Record<string, { S: string }>
        >;
        if (command instanceof Put) return void items.set(Item?.id?.S ?? "", Item ?? {});
        const [after, before] = [v?.[":after"]?.S ?? "", v?.[":before"]?.S ?? ""];
        if (after > before) throw new Error("ValidationException");
        const found = [...items].filter(([id]) => id >= after && id <= before).sort();
        return { Items: found.map(([, item]) => item) };
      }
    },
  };
  const module = createRequire(import.meta.url)("node:module");
  const load = module._load;
  module._load = (name: string, ...rest: unknown[]) =>
    name === "@aws-sdk/client-dynamodb" ? sdk : load(name, ...rest);
  Object.assign(process.env, { RELAY_SECRET: secret, RELAY_TABLE: "hits" });
  try {
    const { handler } = createRequire(import.meta.url)("../../../relay/index.cjs");
    const { picture, token } = await mail();
    const ask = (rawPath: string, rawQueryString = "", headers = {}) =>
      handler({ rawPath, rawQueryString, headers, requestContext: { http: { method: "GET" } } });
    const answer = await ask(new URL(picture).pathname, "", { "user-agent": reader });
    expect(answer).toMatchObject({ statusCode: 200, isBase64Encoded: true });
    const [item] = items.values();
    expect(Number(item?.gone?.N)).toBeGreaterThan(Date.now() / 1000 + 29 * 86_400);
    const key = { authorization: `Bearer ${secret}` };
    expect(JSON.parse((await ask("/hits", "after=", key)).body).hits).toEqual([]);
    vi.setSystemTime(Date.now() + 10_000);
    const { hits } = JSON.parse((await ask("/hits", "after=", key)).body);
    expect(hits).toMatchObject([{ token, link: null, agent: reader }]);
    const rest = await ask("/hits", `after=${hits[0].id}`, key);
    expect(JSON.parse(rest.body).hits).toEqual([]);
    expect((await ask("/hits")).statusCode).toBe(401);
  } finally {
    vi.useRealTimers();
    module._load = load;
  }
});
