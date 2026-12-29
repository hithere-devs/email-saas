import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { appRouter } from "../../api/router";
import { app } from "../../app";
import { openEmbedded, useDatabase } from "../../db";
import { activity, appUse, mailbox, oauthClient, outgoing, thread, user } from "../../db/schema";
import { env } from "../../env";
import { receiveMail } from "../../mail/receive";
import { updateFeature } from "../settings";
import { forgetApps } from "./door";

const handle = openEmbedded();
await handle.migrate();
useDatabase(handle);
const { db } = handle;
afterAll(() => handle.close());

const origin = env().APP_URL.replace(/\/$/, "");
const callback = "https://claude.ai/api/mcp/auth_callback";
const at = (url: string) => url.replace(origin, "");
let cookie = "";
let userId = "";
let mail = "";

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  const joined = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({
      name: "Sam",
      email: "sam@t.example",
      password: "correct horse battery",
    }),
  });
  cookie = joined.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  userId = ((await joined.json()) as { user: { id: string } }).user.id;
  const box = { userId, provider: "sample" as const, name: "Sam" };
  await db.insert(mailbox).values([
    { ...box, id: "work", label: "Work", address: "sam@s.example" },
    { ...box, id: "home", label: "Home", address: "sam@home.example" },
  ]);
  const to = [{ name: "Sam", address: "sam@s.example" }];
  const from = { name: "Maya Chen", address: "maya@x.example" };
  mail = await receiveMail(db, "work", { subject: "Budget", from, to, html: "<p>Is $10 ok?</p>" });
  await receiveMail(db, "home", { subject: "Budget party", from, to, html: "<p>Cake</p>" });
  await updateFeature(db, userId, "apps", { on: true });
});

type Json = Record<string, unknown>;
const json = async (response: Response) => (await response.json()) as Json;

/** Everything an app does to get in, the way Claude does it. */
async function connect(scope = "mail:read mail:draft mail:file offline_access") {
  const refused = await app.request("/mcp", { method: "POST", body: "{}" });
  expect(refused.status).toBe(401);
  const where = refused.headers.get("www-authenticate")?.match(/resource_metadata="([^"]+)"/)?.[1];
  const resource = await json(await app.request(at(where ?? "")));
  expect(resource.resource).toBe(`${origin}/mcp`);
  const [issuer = ""] = resource.authorization_servers as string[];
  const { pathname } = new URL(issuer);
  const server = await json(
    await app.request(`/.well-known/oauth-authorization-server${pathname === "/" ? "" : pathname}`),
  );
  expect(server).toMatchObject({
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
  });
  expect(server.token_endpoint_auth_methods_supported).toContain("none");
  const client = await json(
    await app.request(at(server.registration_endpoint as string), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude",
        redirect_uris: [callback],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
  );
  const verifier = "v".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id as string,
    redirect_uri: callback,
    scope,
    state: "abc",
    code_challenge: Buffer.from(digest).toString("base64url"),
    code_challenge_method: "S256",
    resource: `${origin}/mcp`,
  });
  const authorize = `${at(server.authorization_endpoint as string)}?${query}`;
  // Someone who is not signed in has to do that first.
  const out = await app.request(authorize);
  expect(out.headers.get("location")).toContain("/sign-in?");
  const asked = await app.request(authorize, { headers: { cookie } });
  const page = new URL(asked.headers.get("location") ?? "", origin);
  expect(page.pathname).toBe("/allow");
  const agreed = await json(
    await app.request("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: page.search.slice(1) }),
    }),
  );
  const back = new URL((agreed.url ?? agreed.redirect_uri) as string);
  expect(back.href.startsWith(callback)).toBe(true);
  expect(back.searchParams.get("state")).toBe("abc");
  // Sent by the server of the app, so there is no cookie and no origin.
  const token = await json(
    await app.request(at(server.token_endpoint as string), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code") ?? "",
        redirect_uri: callback,
        client_id: client.client_id as string,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }),
    }),
  );
  expect(token).toMatchObject({ refresh_token: expect.any(String) });
  let id = 0;
  const ask = async (method: string, params: Json = {}) => {
    const response = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token.access_token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    const text = await response.text();
    const data = text.match(/^data: (.+)$/m)?.[1] ?? text;
    return { status: response.status, body: JSON.parse(data) as { result: Json; error?: Json } };
  };
  const use = async (name: string, args: Json) => {
    const { body } = await ask("tools/call", { name, arguments: args });
    const { content, isError } = body.result as {
      content: { text: string }[];
      isError?: boolean;
    };
    return { text: content?.[0]?.text ?? "", isError };
  };
  return { ask, use, clientId: client.client_id as string };
}
const tools = async (ask: Awaited<ReturnType<typeof connect>>["ask"]) =>
  ((await ask("tools/list")).body.result.tools as { name: string }[]).map((t) => t.name);
const as = () => appRouter.createCaller({ db, user: { id: userId } as never });

it("lets an app in after a yes, to look and to write drafts, but never to send", async () => {
  const { ask, use, clientId } = await connect();
  const hello = await ask("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  expect(hello.body.result).toMatchObject({ serverInfo: { name: "hithere-mail" } });
  expect(await tools(ask)).toEqual(["search_mail", "list_mail", "read_mail", "write_draft"]);
  const found = await use("search_mail", { query: "budget" });
  expect(found.text).toContain(mail.slice(0, 8));
  expect((await use("read_mail", { id: mail.slice(0, 8) })).text).toContain("Is $10 ok?");
  const draft = await use("write_draft", { reply_to: mail.slice(0, 8), text: "Yes, fine." });
  expect(draft.text).toContain("It has not been sent");
  expect(await db.select().from(outgoing)).toMatchObject([
    { status: "draft", mailboxId: "work", threadId: mail, to: [{ address: "maya@x.example" }] },
  ]);
  const { apps, uses } = await as().apps.overview();
  expect(apps).toMatchObject([{ clientId, name: "Claude", host: "claude.ai" }]);
  expect(uses[0]?.what).toContain("Wrote a draft");

  // Only apps that nobody ever said yes to are cleared away.
  const inThreeDays = new Date(Date.now() + 3 * 86_400_000);
  await app.request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Nobody",
      redirect_uris: [callback],
      token_endpoint_auth_method: "none",
    }),
  });
  await forgetApps(db);
  expect(await db.select().from(oauthClient)).toHaveLength(2);
  await forgetApps(db, inThreeDays);
  expect(await db.select().from(oauthClient)).toMatchObject([{ clientId }]);

  // Ending it counts at once, although the token itself would last longer.
  await as().apps.disconnect({ clientId });
  expect((await ask("tools/list")).status).toBe(403);
  expect(await db.select().from(appUse)).toEqual([]);
}, 20_000);

it("keeps to what the person allows, in the settings and for this app", async () => {
  await updateFeature(db, userId, "apps", { settings: { may: "file", mailboxIds: ["home"] } });
  const { ask, use } = await connect();
  expect(await tools(ask)).toContain("file_mail");
  // Only the mailbox that was chosen, in every tool.
  expect((await use("search_mail", { query: "budget" })).text).not.toContain(mail.slice(0, 8));
  expect((await use("read_mail", { id: mail.slice(0, 8) })).isError).toBe(true);
  expect((await use("file_mail", { ids: [mail.slice(0, 8)], change: "done" })).isError).toBe(true);
  expect((await use("write_draft", { reply_to: mail.slice(0, 8), text: "x" })).isError).toBe(true);
  await updateFeature(db, userId, "apps", { settings: { mailboxIds: null } });
  await use("file_mail", { ids: [mail.slice(0, 8)], change: "done" });
  expect((await db.select().from(thread).where(eq(thread.id, mail)))[0]?.status).toBe("done");
  expect(await db.select().from(activity)).toMatchObject([{ before: { status: "inbox" } }]);
  await updateFeature(db, userId, "apps", { settings: { may: "read" } });
  expect(await tools(ask)).toEqual(["search_mail", "list_mail", "read_mail"]);
  await updateFeature(db, userId, "apps", { on: false });
  await expect(ask("tools/list")).rejects.toThrow("Not found");
}, 20_000);

it("gives an app no more than it asked for", async () => {
  await updateFeature(db, userId, "apps", { settings: { may: "file" } });
  const { ask } = await connect("mail:read offline_access");
  expect(await tools(ask)).toEqual(["search_mail", "list_mail", "read_mail"]);
}, 20_000);

it("shows nothing at all while nobody uses it", async () => {
  await updateFeature(db, userId, "apps", { on: false });
  for (const path of ["/mcp", "/.well-known/oauth-protected-resource/mcp"])
    expect((await app.request(path)).status).toBe(404);
  const register = await app.request("/api/auth/oauth2/register", { method: "POST", body: "{}" });
  expect(register.status).toBe(404);
  const token = await app.request("/api/auth/token", { headers: { cookie } });
  expect(token.status).toBe(404);
});
