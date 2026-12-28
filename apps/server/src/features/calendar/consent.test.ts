import { eq } from "drizzle-orm";
import superjson from "superjson";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
    GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret",
    AI_BASE_URL: "",
    AI_MODEL: "",
  });
});

import { app } from "../../app";
import { GMAIL_SCOPE } from "../../auth";
import { openEmbedded, useDatabase } from "../../db";
import { account, calendarSource, mailbox, user } from "../../db/schema";
import { FakeGmail } from "../../gmail/fake";
import { FakeCalendar } from "./fake";
import { CALENDAR_SCOPES } from "./google";

/* What happens when Google is asked for the calendar: yes, only half a yes, and no. */

const handle = openEmbedded();
const { db } = handle;
const origin = "http://localhost:3000";
let gmail: FakeGmail;
let calendars: FakeCalendar;
let person = { email: "sam@gmail.example", sub: "g1" };
/** What was ticked last at Google. The newest token can do that and nothing else. */
let ticked: string[] = [];
let count = 0;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  await handle.migrate();
  useDatabase(handle);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/token") {
      const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const at = Math.floor(Date.now() / 1000);
      const claims = {
        ...person,
        iss: "https://accounts.google.com",
        aud: "test-client",
        email_verified: true,
        name: "Sam",
        iat: at,
        exp: at + 3600,
      };
      return Response.json({
        access_token: `access-${++count}`,
        refresh_token: `refresh-${count}`,
        expires_in: 3600,
        token_type: "Bearer",
        scope: ["openid", "email", ...ticked].join(" "),
        id_token: `${part({ alg: "RS256", kid: "k" })}.${part(claims)}.c2ln`,
      });
    }
    const refused = Response.json(
      { error: { errors: [{ reason: "insufficientPermissions" }] } },
      { status: 403 },
    );
    if (url.hostname === "gmail.googleapis.com")
      return ticked.includes(GMAIL_SCOPE) ? gmail.answer(url, init) : refused;
    if (url.hostname === "www.googleapis.com") {
      const needed = CALENDAR_SCOPES[url.pathname.includes("calendarList") ? 0 : 1] as string;
      return ticked.includes(needed) ? calendars.answer(url, init) : refused;
    }
    throw new Error(`Unexpected request to ${url.hostname}`);
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  return handle.close();
});
beforeEach(async () => {
  gmail = new FakeGmail();
  calendars = new FakeCalendar();
  person = { email: "sam@gmail.example", sub: "g1" };
  ticked = [GMAIL_SCOPE];
  await db.delete(user);
});

const cookies = new Map<string, string>();
async function request(path: string, init: RequestInit = {}) {
  const response = await app.request(path, {
    ...init,
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    },
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair = ""] = line.split(";");
    cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
  }
  return response;
}
async function call(path: string) {
  const response = await request(`/api/trpc/${path}`, {
    method: "POST",
    body: JSON.stringify(superjson.serialize(undefined)),
  });
  const data = (await response.json()) as {
    result?: { data: never };
    error?: { json: { message: string } };
  };
  return {
    // biome-ignore lint/suspicious/noExplicitAny: answers vary by call
    data: data.result ? (superjson.deserialize(data.result.data) as any) : null,
    error: data.error?.json.message,
  };
}
/** Goes to Google and back, the way the page does it. */
async function google(link: boolean, scopes?: string[], refused = false) {
  const start = await request(`/api/auth/${link ? "link-social" : "sign-in/social"}`, {
    method: "POST",
    body: JSON.stringify({
      provider: "google",
      callbackURL: "/connect?for=calendar",
      errorCallbackURL: "/connect?for=calendar",
      scopes,
    }),
  });
  const asked = new URL(((await start.json()) as { url: string }).url).searchParams;
  const state = encodeURIComponent(asked.get("state") ?? "");
  const back = await request(
    `/api/auth/callback/google?${refused ? "error=access_denied" : "code=abc"}&state=${state}`,
  );
  return { asked, landed: back.headers.get("location") ?? "" };
}
async function withMail() {
  cookies.clear();
  await google(false);
  expect((await call("connectGmail")).data.id).toBeTruthy();
}
const tokens = async () => (await db.select().from(account))[0];

it("asks for mail and calendar together, and both work afterwards", async () => {
  await withMail();
  ticked = [GMAIL_SCOPE, ...CALENDAR_SCOPES];
  const { asked, landed } = await google(true, CALENDAR_SCOPES);
  for (const scope of ticked) expect(asked.get("scope")).toContain(scope);
  expect(asked.get("include_granted_scopes")).toBe("true");
  expect(asked.get("access_type")).toBe("offline");
  expect(landed).toBe("/connect?for=calendar");
  expect((await call("calendar.connectGoogle")).data).toEqual({ connected: 1, lostMail: [] });
  expect(await db.select().from(calendarSource)).toMatchObject([
    { name: "sam@gmail.example", state: "ready" },
  ]);
  // Still one sign-in and one mailbox, and renewing mail finds the same one.
  expect(await db.select().from(account)).toHaveLength(1);
  await db.update(mailbox).set({ syncState: "reconnect" });
  await google(true);
  await call("connectGmail");
  expect(await db.select().from(mailbox)).toMatchObject([{ syncState: "ready" }]);
});

it("leaves everything as it was when the person says no at Google", async () => {
  await withMail();
  const before = await tokens();
  const { landed } = await google(true, CALENDAR_SCOPES, true);
  expect(landed).toContain("error=access_denied");
  expect(await tokens()).toMatchObject({
    refreshToken: before?.refreshToken,
    scope: before?.scope,
  });
  expect((await call("calendar.connectGoogle")).error).toContain("Your mail keeps working");
  expect(await db.select().from(mailbox)).toMatchObject([{ syncState: "importing" }]);
});

it("explains a half yes: no list of calendars, or no events", async () => {
  await withMail();
  ticked = [GMAIL_SCOPE, CALENDAR_SCOPES[1] as string];
  await google(true, CALENDAR_SCOPES);
  expect((await call("calendar.connectGoogle")).error).toContain("tick both boxes");
  expect(await db.select().from(calendarSource)).toEqual([]);
  expect(await db.select().from(mailbox)).toMatchObject([{ syncState: "importing" }]);
});

it("notices at once when the box for mail was unticked, and connecting again repairs it", async () => {
  await withMail();
  ticked = [...CALENDAR_SCOPES];
  await google(true, CALENDAR_SCOPES);
  expect((await call("calendar.connectGoogle")).data).toEqual({
    connected: 1,
    lostMail: ["sam@gmail.example"],
  });
  expect(await db.select().from(mailbox)).toMatchObject([{ syncState: "reconnect" }]);
  ticked = [GMAIL_SCOPE, ...CALENDAR_SCOPES];
  await google(true);
  await call("connectGmail");
  expect(await db.select().from(mailbox)).toMatchObject([{ syncState: "ready" }]);
});

it("does not turn an address that is only there for its calendar into a mailbox", async () => {
  await withMail();
  person = { email: "work@gmail.example", sub: "g2" };
  ticked = [GMAIL_SCOPE, ...CALENDAR_SCOPES];
  Object.assign(calendars.calendars[0] ?? {}, { id: "work@gmail.example" });
  await google(true, CALENDAR_SCOPES);
  await call("calendar.connectGoogle");
  // Later the first mailbox has to be renewed.
  const [box] = await db.select().from(mailbox);
  await db
    .update(account)
    .set({ updatedAt: new Date(Date.now() - 3_600_000) })
    .where(eq(account.accountId, "g2"));
  await db.update(mailbox).set({ syncState: "reconnect" });
  person = { email: "sam@gmail.example", sub: "g1" };
  await google(true);
  expect((await call("connectGmail")).data.id).toBe(box?.id);
  // And when they do want its mail, that works too.
  person = { email: "work@gmail.example", sub: "g2" };
  gmail.address = "work@gmail.example";
  await google(true);
  await call("connectGmail");
  expect(await db.select().from(mailbox)).toHaveLength(2);
});

it("does nothing for someone who is not signed in", async () => {
  cookies.clear();
  expect((await call("calendar.connectGoogle")).error).toContain("Sign in");
});
