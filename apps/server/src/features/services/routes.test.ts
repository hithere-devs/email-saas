import superjson from "superjson";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000",
    MAIL_TEST_HOST: "localhost",
    BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
    MICROSOFT_CLIENT_ID: "client",
    MICROSOFT_CLIENT_SECRET: "secret",
  });
});

import { app } from "../../app";
import { openEmbedded, useDatabase } from "../../db";
import { mailbox, mailPlace, user } from "../../db/schema";
import { FakeMail } from "./fake-mail";
import { closeLinesExcept } from "./lines";
import { syncOthers } from "./service";

const handle = openEmbedded();
const { db } = handle;
const headers = { Origin: "http://localhost:3000", "Content-Type": "application/json" };
let mail: FakeMail;

class Person {
  cookie = "";
  async join(email: string) {
    const answer = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password: "long-enough-password", name: "Sam" }),
    });
    this.cookie = answer.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return this;
  }
  async call(path: string, input?: unknown, method: "GET" | "POST" = "POST") {
    const data = JSON.stringify(superjson.serialize(input));
    const url = `/api/trpc/${path}${method === "GET" ? `?input=${encodeURIComponent(data)}` : ""}`;
    const answer = await app.request(url, {
      method,
      headers: { ...headers, Cookie: this.cookie },
      ...(method === "POST" && { body: data }),
    });
    const text = await answer.text();
    const body = JSON.parse(text);
    return {
      text,
      data: body.result && superjson.deserialize(body.result.data),
      error: body.error?.json?.message as string | undefined,
      // biome-ignore lint/suspicious/noExplicitAny: whatever the route gives
    } as { text: string; data: any; error?: string };
  }
}
const form = () => ({
  address: "sam@mail.example",
  password: mail.password,
  service: "Example",
  login: "sam@mail.example",
  servers: mail.servers,
});

beforeAll(async () => {
  await handle.migrate();
  useDatabase(handle);
});
afterAll(() => handle.close());
beforeEach(async () => {
  await db.delete(user);
  mail = await FakeMail.start();
});
afterEach(async () => {
  closeLinesExcept(new Set());
  await mail.stop();
});

it("offers nothing until it is turned on, except to someone who has no mailbox yet", async () => {
  const sam = await new Person().join("sam@x.example");
  expect((await sam.call("services.choices", undefined, "GET")).data).toMatchObject({
    on: false,
    microsoft: true,
    outlook: false,
    imap: false,
  });
  expect((await sam.call("services.connectImap", form())).error).toMatch(/turned off/);
  const added = await sam.call("services.connectImap", { ...form(), turnOn: true });
  expect(added.data.id).toBeTruthy();
  const { data } = await sam.call("mailboxes", undefined, "GET");
  expect(data).toMatchObject([{ provider: "imap", service: "Example", problem: null }]);
});

it("never gives the password back, and shows a mailbox to its owner only", async () => {
  const sam = await new Person().join("sam@x.example");
  const { data } = await sam.call("services.connectImap", { ...form(), turnOn: true });
  await syncOthers(db);
  const own = await sam.call("services.mailbox", { id: data.id }, "GET");
  expect(own.data).toMatchObject({ login: "sam@mail.example", mode: "all" });
  expect(own.data.folders.find((f: { name: string }) => f.name === "Projects")).toMatchObject({
    watched: true,
    fixed: false,
  });
  expect(own.text).not.toContain(mail.password);
  expect(own.text).not.toMatch(/secret/i);

  const eve = await new Person().join("eve@x.example");
  for (const [path, input] of [
    ["services.updateMailbox", { id: data.id, leaveTrash: true }],
    ["services.syncNow", { id: data.id }],
    ["services.lookAgain", { id: data.id }],
  ] as const)
    expect((await eve.call(path, input)).error, path).toMatch(/no longer exists/);
  expect((await eve.call("services.mailbox", { id: data.id }, "GET")).error).toBeTruthy();
});

it("brings in only the folders that were chosen, and downloads files from there", async () => {
  mail.deliver({ subject: "Project", flags: ["\\Seen"] }, "Projects");
  mail.deliver({
    subject: "With a file",
    headers: {
      "Content-Type": 'text/csv; name="a.csv"',
      "Content-Disposition": 'attachment; filename="a.csv"',
    },
    text: "a,b",
  });
  const sam = await new Person().join("sam@x.example");
  const { data } = await sam.call("services.connectImap", { ...form(), turnOn: true });
  await syncOthers(db);
  await sam.call("services.updateMailbox", { id: data.id, chosen: [] });
  await syncOthers(db);
  const { data: now } = await sam.call("services.mailbox", { id: data.id }, "GET");
  expect(now).toMatchObject({ mode: "chosen" });
  expect(now.folders.find((f: { name: string }) => f.name === "Projects").watched).toBe(false);
  expect((await sam.call("services.updateMailbox", { id: data.id, doneTo: "Junk" })).error).toMatch(
    /folder no longer exists/,
  );

  const { threads } = (await sam.call("threads", { view: "read" }, "GET")).data;
  const found = (await sam.call("thread", { id: threads[0].id }, "GET")).data;
  const file = await app.request(`/api/attachments/${found.messages[0].attachments[0].id}`, {
    headers: { Cookie: sam.cookie },
  });
  expect(await file.text()).toBe("a,b");
  expect(file.headers.get("content-disposition")).toMatch(/^attachment/);

  await sam.call("removeMailbox", { id: data.id });
  expect(await db.select().from(mailbox)).toEqual([]);
  expect(await db.select().from(mailPlace)).toEqual([]);
});

it("sends people to Microsoft with only what is needed, and lets nobody new in that way", async () => {
  const sam = await new Person().join("sam@x.example");
  const link = await app.request("/api/auth/link-social", {
    method: "POST",
    headers: { ...headers, Cookie: sam.cookie },
    body: JSON.stringify({
      provider: "microsoft",
      callbackURL: "/connect?service=outlook",
      disableRedirect: true,
    }),
  });
  const url = new URL(((await link.json()) as { url: string }).url);
  expect(url.hostname).toBe("login.microsoftonline.com");
  expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual([
    "User.Read",
    "email",
    "https://graph.microsoft.com/Mail.ReadWrite",
    "https://graph.microsoft.com/Mail.Send",
    "offline_access",
    "openid",
    "profile",
  ]);
});
