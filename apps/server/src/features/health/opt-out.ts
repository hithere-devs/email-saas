import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Hono, Context as WebContext } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Db } from "../../db";
import { mailbox } from "../../db/schema";
import { authSecret, env } from "../../env";
import { textToHtml } from "../../mail/html";
import { isPublicAddress } from "../../mail/tracking";
import { tell } from "../phone/tell";
import { type FeatureSettings, getFeature } from "../settings";
import { addNever } from "./never";

/*
 * A way for people to say that they don't want these emails. The address carries who it is about and
 * a proof that it was made here, so nothing has to be stored and nobody can opt out someone else by
 * guessing.
 */

const proof = (data: string) =>
  createHmac("sha256", authSecret()).update(`opt-out\n${data}`).digest().subarray(0, 16);

export function optOutCode(mailboxId: string, address: string) {
  const data = Buffer.from(JSON.stringify([mailboxId, address.toLowerCase()])).toString(
    "base64url",
  );
  return `${data}.${proof(data).toString("base64url")}`;
}
export function readCode(code: string): { mailboxId: string; address: string } | null {
  const [data = "", given = ""] = code.split(".");
  const wanted = proof(data);
  const got = Buffer.from(given, "base64url");
  if (got.length !== wanted.length || !timingSafeEqual(got, wanted)) return null;
  try {
    const [mailboxId, address] = JSON.parse(Buffer.from(data, "base64url").toString());
    return typeof mailboxId === "string" && typeof address === "string"
      ? { mailboxId, address }
      : null;
  } catch {
    return null;
  }
}

/** People can only answer this way when they can reach this server. A tracking relay is not enough. */
export const canOptOut = () => isPublicAddress(env().APP_URL);

const plain = (text: string) => textToHtml(text).replace(/^<p>|<\/p>$/g, "");

/** What is added to one email as it leaves. The copy that is kept stays as it was written. */
export function withOptOut(
  { optOutText, optOutLink }: Pick<FeatureSettings<"health">, "optOutText" | "optOutLink">,
  mailboxId: string,
  address: string,
) {
  const url = `${env().APP_URL.replace(/\/$/, "")}/t/out/${optOutCode(mailboxId, address)}`;
  return {
    html: `<p style="margin-top:2em;font-size:12px;color:#767676">${optOutText ? `${plain(optOutText)} ` : ""}<a href="${url}" style="color:#767676">${plain(optOutLink)}</a>.</p>`,
    text: `\n\n${optOutText ? `${optOutText} ` : ""}${optOutLink}: ${url}`,
    headers: {
      "List-Unsubscribe": `<${url}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

export async function recordOptOut(db: Db, code: string) {
  const read = readCode(code);
  if (!read) return null;
  const [box] = await db.select().from(mailbox).where(eq(mailbox.id, read.mailboxId));
  if (!box) return null;
  const { settings } = await getFeature(db, box.userId, "health");
  const added = settings.fillOptOuts
    ? await addNever(db, box.userId, [{ address: read.address, why: "opted_out" }])
    : 1;
  // Pressing it twice is not news.
  if (added)
    await tell(db, box.userId, {
      kind: "health",
      title: `${read.address} does not want these emails`,
      body: settings.fillOptOuts
        ? "Automatic mail no longer goes there."
        : "Nothing was changed. Add them to your never write to list if you agree.",
      url: "/mail/health/never",
      tag: `opt-out-${read.address}`,
    });
  return { box, stopped: settings.fillOptOuts };
}

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:18px/1.5 ui-sans-serif,system-ui,sans-serif;background:light-dark(#c6de9d,#34432a);color:light-dark(#261329,#f3edf3)}
main{max-width:30rem;padding:2rem}h1{font-size:1.75rem;line-height:1.15;margin:0 0 .75rem;text-wrap:balance}p{margin:0 0 1.5rem}
button{font:inherit;font-weight:600;min-height:2.75rem;padding:0 1.25rem;border:0;border-radius:6px;background:light-dark(#551c50,#c6de9d);color:light-dark(#fff,#1d2911);cursor:pointer}</style>
</head><body><main><h1>${title}</h1>${body}</main></body></html>`;

/** Outside /api, because it is for people without an account, and mail programs write to it directly. */
export function optOutPages(app: Hono, db: () => Db) {
  const send = (c: WebContext, title: string, body: string, status: 200 | 404 = 200) => {
    c.header("Cache-Control", "no-store, max-age=0");
    c.header("Referrer-Policy", "no-referrer");
    return c.html(page(title, body), status);
  };
  const gone = (c: WebContext) =>
    send(c, "This link no longer works", "<p>Answer the email and say it there.</p>", 404);

  // Programs open links to check them. So opening it only asks, and nothing changes yet.
  app.get("/t/out/:code", async (c) => {
    const read = readCode(c.req.param("code"));
    const [box] = read
      ? await db().select().from(mailbox).where(eq(mailbox.id, read.mailboxId))
      : [];
    if (!read || !box) return gone(c);
    return send(
      c,
      `Stop these emails from ${plain(box.name)}?`,
      `<p>${plain(read.address)} will no longer get automatic emails from ${plain(box.address)}.</p><form method="post"><button>Stop them</button></form>`,
    );
  });
  app.post("/t/out/:code", bodyLimit({ maxSize: 10_000 }), async (c) => {
    const done = await recordOptOut(db(), c.req.param("code"));
    if (!done) return gone(c);
    // Only what is true: without the list, a person has to act on it.
    return done.stopped
      ? send(c, "You won't get these emails any more", "<p>You can close this page.</p>")
      : send(c, `${plain(done.box.name)} knows about it now`, "<p>You can close this page.</p>");
  });
}
