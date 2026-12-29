import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { and, eq, lt, notExists } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { getAuth } from "../../auth";
import type { Db } from "../../db";
import { feature, oauthClient, oauthConsent, user } from "../../db/schema";
import { getFeature } from "../settings";
import { appScopes, appsAddress, appsPossible } from "./address";
import { mailServer } from "./server";

/** Requests that other apps send from their own servers, without a cookie. */
export const isTokenRequest = (path: string) =>
  /^\/api\/auth\/oauth2\/(token|register|revoke|introspect)$/.test(path);

/** While nobody here uses this, there is nothing to find. */
async function inUse(db: Db) {
  if (!appsPossible()) return false;
  const [someone] = await db
    .select({ on: feature.on })
    .from(feature)
    .where(and(eq(feature.name, "apps"), eq(feature.on, true)))
    .limit(1);
  return Boolean(someone);
}

/** Anyone can register an app, so the ones that nobody ever said yes to don't stay. */
export const forgetApps = (db: Db, now = new Date()) =>
  db
    .delete(oauthClient)
    .where(
      and(
        lt(oauthClient.createdAt, new Date(now.getTime() - 2 * 86_400_000)),
        notExists(
          db
            .select({ id: oauthConsent.id })
            .from(oauthConsent)
            .where(eq(oauthConsent.clientId, oauthClient.clientId)),
        ),
      ),
    );

const refuse = (text: string, status: 403 | 404) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: text } }, { status });

/** The address that Claude, ChatGPT and others talk to, and what they need to sign in. */
export function appDoor(app: Hono, db: () => Db) {
  const onlyInUse = async (c: Context, next: () => Promise<void>) => {
    if (!(await inUse(db()))) return c.text("Not found.", 404);
    return next();
  };
  app.use("/api/auth/oauth2/*", onlyInUse);
  app.on(["GET", "OPTIONS"], "/.well-known/*", onlyInUse, async (c) => {
    const answer = await getAuth().handler(c.req.raw);
    return new Response(answer.body, answer);
  });
  app.all("/mcp", onlyInUse, async (c) => {
    if (c.req.method !== "POST") return c.text("Only POST works here.", 405, { Allow: "POST" });
    const handler = requireMcpAuth(
      getAuth(),
      async (request, claims) => {
        const userId = String(claims.sub ?? "");
        const [person] = await db().select({ id: user.id }).from(user).where(eq(user.id, userId));
        const { on, settings } = await getFeature(db(), userId, "apps");
        if (!person || !on)
          return refuse("Connected apps are turned off in the settings of Hithere Mail.", 403);
        const clientId = String(claims.client_id ?? claims.azp ?? "");
        // The token itself stays valid for a while. Disconnecting an app still ends it at once.
        const [agreed] = await db()
          .select({ id: oauthConsent.id })
          .from(oauthConsent)
          .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
          .limit(1);
        if (!agreed) return refuse("This app was disconnected. Connect it again.", 403);
        const who = {
          db: db(),
          userId,
          clientId,
          scopes: String(claims.scope ?? "").split(" "),
        };
        // Every request stands on its own, so a setting changed a moment ago already counts.
        return createMcpHandler(() => mailServer(who, settings)).fetch(request);
      },
      { resource: appsAddress(), challengeScopes: [...appScopes] },
    );
    const answer = await handler(c.req.raw);
    return new Response(answer.body, answer);
  });
}
