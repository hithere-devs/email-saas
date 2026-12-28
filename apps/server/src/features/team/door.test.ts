import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { app } from "../../app";
import { openEmbedded, useDatabase } from "../../db";
import { feature, mailbox, teamInvite, teamMember, user } from "../../db/schema";
import { env } from "../../env";
import { boxesFor } from "../../mail/access";
import { invite, listInvites, revokeInvite, startSharing } from "./invite";

const handle = openEmbedded();
await handle.migrate();
useDatabase(handle);
const { db } = handle;
env().GOOGLE_CLIENT_ID = "client";
env().GOOGLE_CLIENT_SECRET = "secret";
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  env().SIGN_UPS = "off";
  await db.insert(user).values({ id: "owner", name: "Olga", email: "olga@t.example" });
  await db.insert(feature).values({ userId: "owner", name: "team", on: true });
  await db.insert(mailbox).values([
    { id: "a", userId: "owner", provider: "sample", name: "Support", address: "help@s.example" },
    { id: "b", userId: "owner", provider: "sample", name: "Private", address: "me@s.example" },
  ]);
  await startSharing(db, "owner", "a");
});
afterAll(async () => {
  env().SIGN_UPS = undefined;
  env().GOOGLE_CLIENT_ID = undefined;
  env().GOOGLE_CLIENT_SECRET = undefined;
  await handle.close();
});

const origin = env().APP_URL;
const post = (path: string, body: unknown, cookie = "") =>
  app.request(path, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const join = (name: string, cookie = "") =>
  post(
    "/api/auth/sign-up/email",
    { name, email: `${name}@test.example`, password: "correct horse battery" },
    cookie,
  );
const make = (extra: Partial<Parameters<typeof invite>[2]> = {}) =>
  invite(db, "owner", { mailboxIds: ["a"], role: "answer", days: 7, ...extra });
const accounts = async () => (await db.select().from(user)).map((u) => u.name).sort();

it("lets exactly one invited person into a private server", async () => {
  const { key } = await make();
  // Knowing the address of the page is not enough.
  expect((await join("stranger")).status).toBe(403);
  expect((await post("/api/team/invitation", { key: "x".repeat(32) })).status).toBe(404);

  const looked = await post("/api/team/invitation", { key });
  expect(await looked.json()).toMatchObject({
    by: "Olga",
    role: "answer",
    mailboxes: [{ address: "help@s.example" }],
  });
  const cookie = cookies(looked);
  expect(looked.headers.get("set-cookie")).toMatch(/HttpOnly/i);
  expect((await join("nina", cookie)).status).toBe(200);
  const [nina] = await db.select().from(user).where(eq(user.name, "nina"));
  expect((await boxesFor(db, nina?.id ?? "")).map((b) => [b.id, b.right])).toEqual([
    ["a", "answer"],
  ]);
  // The link is used up, for the same browser and for any other.
  expect((await join("second", cookie)).status).toBe(403);
  expect((await post("/api/team/invitation", { key })).status).toBe(404);
  expect(await accounts()).toEqual(["Olga", "nina"]);
});

it("never makes two accounts from one link, not even at the same moment", async () => {
  const cookie = cookies(await post("/api/team/invitation", { key: (await make()).key }));
  const answers = await Promise.all(["one", "two", "three"].map((name) => join(name, cookie)));
  expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
  expect(await accounts()).toHaveLength(2);
});

it("does not open for anything else: visitors, made-up cookies, old or withdrawn links", async () => {
  const { key, id } = await make();
  const cookie = cookies(await post("/api/team/invitation", { key }));
  expect((await post("/api/auth/sign-in/anonymous", {}, cookie)).ok).toBe(false);
  expect((await join("forger", `hithere_invitation=${key}.made-up`)).status).toBe(403);
  await db.update(teamInvite).set({ expiresAt: new Date(Date.now() - 1000) });
  expect((await join("late", cookie)).status).toBe(403);
  await db.update(teamInvite).set({ expiresAt: new Date(Date.now() + 1e7) });
  await revokeInvite(db, "owner", id);
  expect((await join("withdrawn", cookie)).status).toBe(403);
  expect(await accounts()).toEqual(["Olga"]);
});

it("stops working when whoever made it may no longer invite", async () => {
  const { key } = await make();
  const cookie = cookies(await post("/api/team/invitation", { key }));
  await db.update(feature).set({ on: false });
  expect((await join("nina", cookie)).status).toBe(403);
});

it("can be for one address only", async () => {
  const { key } = await make({ address: "Nina@Test.example" });
  const cookie = cookies(await post("/api/team/invitation", { key }));
  expect((await join("someone", cookie)).status).toBe(403);
  expect((await join("nina", cookie)).status).toBe(200);
});

it("works for people who sign up with Google, whose answer comes from another site", async () => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  let who = "";
  vi.stubGlobal("fetch", async () =>
    Response.json({
      access_token: "t",
      refresh_token: "r",
      expires_in: 3600,
      token_type: "Bearer",
      id_token: `${part({ alg: "none" })}.${part({ sub: who, name: who, email: `${who}@gmail.example`, email_verified: true })}.x`,
    }),
  );
  const signUp = async (name: string, invitation = "") => {
    who = name;
    const start = await post(
      "/api/auth/sign-in/social",
      { provider: "google", callbackURL: "/connect" },
      invitation,
    );
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state");
    return app.request(`/api/auth/callback/google?code=c&state=${state}`, {
      headers: { cookie: `${cookies(start)}; ${invitation}` },
    });
  };
  await signUp("stranger");
  expect(await accounts()).toEqual(["Olga"]);
  const cookie = cookies(await post("/api/team/invitation", { key: (await make()).key }));
  expect((await signUp("nina", cookie)).headers.get("location")).toContain("/connect");
  vi.unstubAllGlobals();
  const [nina] = await db.select().from(user).where(eq(user.name, "nina"));
  expect((await boxesFor(db, nina?.id ?? "")).map((b) => b.id)).toEqual(["a"]);
});

it("adds a mailbox for someone who already has an account", async () => {
  env().SIGN_UPS = undefined;
  const signed = cookies(await join("nina"));
  const { key } = await make({ role: "read" });
  expect((await post("/api/team/join", {})).status).toBe(401);
  const cookie = `${signed}; ${cookies(await post("/api/team/invitation", { key }, signed))}`;
  expect(await (await post("/api/team/join", {}, cookie)).json()).toEqual({ mailboxIds: ["a"] });
  expect((await post("/api/team/join", {}, cookie)).status).toBe(400);
  const [nina] = await db.select().from(user).where(eq(user.name, "nina"));
  expect((await boxesFor(db, nina?.id ?? "")).map((b) => b.right)).toEqual(["read"]);
  // The owner has not become a member of their own mailbox by looking at the link.
  expect(await db.select().from(teamMember).where(eq(teamMember.userId, "owner"))).toMatchObject([
    { role: "own" },
  ]);
});

it("only invites to shared mailboxes, and keeps no key", async () => {
  await expect(make({ mailboxIds: ["b"] })).rejects.toThrow("only invite people to shared");
  const { key } = await make();
  expect(JSON.stringify(await db.select().from(teamInvite))).not.toContain(key);
  expect(JSON.stringify(await listInvites(db, "owner"))).not.toContain("keyHash");
});
