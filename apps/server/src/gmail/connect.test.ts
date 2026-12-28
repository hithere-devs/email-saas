import { eq, ne } from "drizzle-orm";
import superjson from "superjson";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
    SAMPLE_MAILBOX: "1",
    GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret",
    AI_BASE_URL: "",
    AI_MODEL: "",
  });
});

import { app } from "../app";
import { GMAIL_SCOPE } from "../auth";
import { openEmbedded, useDatabase } from "../db";
import { account, mailbox, user } from "../db/schema";
import { gmailFor } from "./connect";
import { FakeGmail } from "./fake";
import { syncNext } from "./sync";

const handle = openEmbedded();
const { db } = handle;
const origin = "http://localhost:3000";
const json = { Origin: origin, "Content-Type": "application/json" };
let gmail: FakeGmail;
let google = { email: "sam@gmail.example", sub: "g1", scope: `openid email ${GMAIL_SCOPE}` };
const revoked: string[] = [];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  await handle.migrate();
  useDatabase(handle);
  // Stands in for Google. Anything else would be a mistake in the test.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "oauth2.googleapis.com" && url.pathname === "/token") {
      const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const claims = {
        ...google,
        iss: "https://accounts.google.com",
        aud: "test-client",
        email_verified: true,
        name: "Sam Google",
        iat: now,
        exp: now + 3600,
      };
      return Response.json({
        access_token: "plain-access-token",
        refresh_token: "plain-refresh-token",
        expires_in: 3600,
        token_type: "Bearer",
        scope: google.scope,
        id_token: `${part({ alg: "RS256", kid: "k" })}.${part(claims)}.c2ln`,
      });
    }
    if (url.hostname === "oauth2.googleapis.com" && url.pathname === "/revoke") {
      revoked.push(String(init?.body));
      return new Response("{}");
    }
    if (url.hostname === "gmail.googleapis.com") return gmail.answer(url, init);
    throw new Error(`Unexpected request to ${url.hostname}`);
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  return handle.close();
});
beforeEach(async () => {
  gmail = new FakeGmail();
  google = { email: "sam@gmail.example", sub: "g1", scope: `openid email ${GMAIL_SCOPE}` };
  await db.delete(user);
});

class Browser {
  private cookies = new Map<string, string>();
  async fetch(path: string, init: RequestInit = {}) {
    const response = await app.request(path, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      },
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }
  post = (path: string, body: unknown) =>
    this.fetch(path, { method: "POST", headers: json, body: JSON.stringify(body) });
  /** Goes to Google and back. `link` adds Google to the account that is signed in. */
  async google(link = false) {
    const start = await this.post(link ? "/api/auth/link-social" : "/api/auth/sign-in/social", {
      provider: "google",
      callbackURL: "/connect",
      errorCallbackURL: "/sign-in",
    });
    const url = new URL(((await start.json()) as { url: string }).url);
    const back = await this.fetch(
      `/api/auth/callback/google?code=abc&state=${encodeURIComponent(url.searchParams.get("state") ?? "")}`,
    );
    return { asked: url.searchParams, landed: back.headers.get("location") ?? "" };
  }
  async call(path: string, method = "GET", input?: unknown) {
    const body = JSON.stringify(superjson.serialize(input));
    const response = await this.fetch(
      `/api/trpc/${path}${method === "GET" ? `?input=${encodeURIComponent(body)}` : ""}`,
      { method, headers: json, body: method === "POST" ? body : undefined },
    );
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
}

describe("connecting Gmail", () => {
  it("signs in, starts the import and shows real mail", async () => {
    gmail.deliver({ id: "a", subject: "Real mail" });
    const browser = new Browser();
    const { asked, landed } = await browser.google();
    expect(asked.get("scope")).toContain(GMAIL_SCOPE);
    expect(asked.get("access_type")).toBe("offline");
    expect(landed).toBe("/connect");

    expect((await browser.call("connectGmail", "POST")).data.id).toBeTruthy();
    expect((await browser.call("mailboxes")).data).toMatchObject([
      {
        provider: "gmail",
        address: "sam@gmail.example",
        name: "Sam Google",
        syncState: "importing",
      },
    ]);
    await syncNext(db, gmailFor);
    const { threads } = (await browser.call("threads", "GET", { view: "read" })).data;
    expect(threads).toMatchObject([{ subject: "Real mail" }]);
  });

  it("stores tokens encrypted and never sends them to the browser", async () => {
    const browser = new Browser();
    await browser.google();
    await browser.call("connectGmail", "POST");
    const [row] = await db.select().from(account);
    expect(row?.refreshToken).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain("plain-");
    const seen = JSON.stringify([
      await browser.call("mailboxes"),
      await (await browser.fetch("/api/auth/get-session")).json(),
      await (await browser.fetch("/api/auth/list-accounts")).json(),
    ]);
    expect(seen).not.toMatch(/plain-|refreshToken|accessToken/);
  });

  it("does not hand Gmail to someone who registered the address first", async () => {
    const attacker = new Browser();
    const signedUp = await attacker.post("/api/auth/sign-up/email", {
      name: "Mallory",
      email: "sam@gmail.example",
      password: "attacker-password",
    });
    expect(signedUp.status).toBe(200);
    const owner = new Browser();
    const { landed } = await owner.google();
    expect(landed).toContain("error=");
    expect(await db.select().from(account).where(eq(account.providerId, "google"))).toEqual([]);
    expect((await attacker.call("connectGmail", "POST")).error).toContain(
      "Google didn't give access",
    );
  });

  it("can be added to an account that has a password, and replaces sample mail", async () => {
    const browser = new Browser();
    await browser.post("/api/auth/sign-up/email", {
      name: "Sam",
      email: "sam@work.example",
      password: "a-long-password",
    });
    await browser.call("addSampleMailbox", "POST");
    await browser.google(true);
    await browser.call("connectGmail", "POST");
    expect((await browser.call("mailboxes")).data).toMatchObject([{ provider: "gmail" }]);
    expect(await db.select().from(user)).toHaveLength(1);
  });

  it("adds a second address next to the first, whichever was renewed last", async () => {
    const browser = new Browser();
    await browser.google();
    await browser.call("connectGmail", "POST");
    const first = google;
    google = { ...google, email: "sam.home@gmail.example", sub: "g2" };
    gmail.address = "sam.home@gmail.example";
    await browser.google(true);
    // Syncing renewed the first one in the meantime.
    await db
      .update(account)
      .set({ updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(account.accountId, first.sub));
    const added = (await browser.call("connectGmail", "POST")).data.id;
    const { data } = await browser.call("mailboxes");
    expect(data).toMatchObject([
      { address: "sam@gmail.example", label: "sam", color: "plum" },
      { id: added, address: "sam.home@gmail.example", label: "sam.home", color: "sea" },
    ]);
    expect(await db.select().from(user)).toHaveLength(1);

    // Taking one away and adding it again works, and leaves the other alone.
    await browser.call("removeMailbox", "POST", { id: added });
    await browser.google(true);
    expect((await browser.call("connectGmail", "POST")).data.id).not.toBe(added);
    expect((await browser.call("mailboxes")).data).toHaveLength(2);
  });

  it("explains when the Gmail box was not ticked", async () => {
    google.scope = "openid email";
    const browser = new Browser();
    await browser.google();
    expect((await browser.call("connectGmail", "POST")).error).toContain("tick the box");
  });

  it("explains when the Gmail API is turned off", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const browser = new Browser();
    await browser.google();
    gmail.before = () =>
      Response.json({ error: { errors: [{ reason: "accessNotConfigured" }] } }, { status: 403 });
    expect((await browser.call("connectGmail", "POST")).error).toContain("turned on");
  });

  it("continues after access was lost, without importing again", async () => {
    gmail.deliver({ id: "a" });
    const browser = new Browser();
    await browser.google();
    await browser.call("connectGmail", "POST");
    await db.update(mailbox).set({ syncState: "reconnect", syncFailures: 9 });
    await browser.google();
    await browser.call("connectGmail", "POST");
    const boxes = await db.select().from(mailbox);
    expect(boxes).toMatchObject([{ syncState: "ready", syncFailures: 0 }]);
  });

  it("renews the mailbox that lost access, and not the one that works", async () => {
    const browser = new Browser();
    await browser.google();
    await browser.call("connectGmail", "POST");
    const first = google;
    google = { ...google, email: "sam.home@gmail.example", sub: "g2" };
    gmail.address = "sam.home@gmail.example";
    await browser.google(true);
    const home = (await browser.call("connectGmail", "POST")).data.id;
    // Only the first one ends. The second one keeps being renewed by syncing.
    google = first;
    gmail.address = "Sam@gmail.example";
    const [lost] = await db.select().from(mailbox).where(ne(mailbox.id, home));
    await db
      .update(mailbox)
      .set({ syncState: "reconnect", syncFailures: 9 })
      .where(eq(mailbox.id, lost?.id ?? ""));
    await browser.google(true);
    await db
      .update(account)
      .set({ updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(account.accountId, "g2"));
    expect((await browser.call("connectGmail", "POST")).data.id).toBe(lost?.id);
    const { data } = await browser.call("mailboxes");
    expect(data).toHaveLength(2);
    expect(data.map((b: { syncState: string }) => b.syncState)).not.toContain("reconnect");
  });

  it("gives the access back when disconnected", async () => {
    const browser = new Browser();
    await browser.google();
    const { id } = (await browser.call("connectGmail", "POST")).data;
    await browser.call("removeMailbox", "POST", { id });
    expect(revoked.at(-1)).toBe("token=plain-access-token");
    expect((await db.select().from(account))[0]).toMatchObject({
      accessToken: null,
      refreshToken: null,
    });
    expect((await browser.call("mailboxes")).data).toEqual([]);
  });
});

describe("files", () => {
  const withFile = async () => {
    gmail.deliver({
      id: "f",
      payload: {
        mimeType: "multipart/mixed",
        parts: [
          {
            partId: "0",
            mimeType: "text/html",
            body: { data: Buffer.from('<img src="cid:pic">').toString("base64url") },
          },
          {
            partId: "1",
            mimeType: "text/html",
            filename: 'evil".html',
            headers: [{ name: "Content-Disposition", value: "attachment" }],
            body: { attachmentId: "x", size: 9 },
          },
          {
            partId: "2",
            mimeType: "image/png",
            filename: "pic.png",
            headers: [{ name: "Content-ID", value: "<pic>" }],
            body: { attachmentId: "y", size: 9 },
          },
        ],
      },
    });
    const browser = new Browser();
    await browser.google();
    await browser.call("connectGmail", "POST");
    await syncNext(db, gmailFor);
    const { threads } = (await browser.call("threads", "GET", { view: "read" })).data;
    return { browser, mail: (await browser.call("thread", "GET", { id: threads[0].id })).data };
  };

  it("download safely, and pictures in the text show in place", async () => {
    const { browser, mail } = await withFile();
    const [message] = mail.messages;
    expect(message.attachments).toMatchObject([{ name: 'evil".html', downloadable: true }]);
    const file = await browser.fetch(`/api/attachments/${message.attachments[0].id}`);
    expect(await file.text()).toBe("file x");
    // A web page from a stranger must never open as part of this site.
    expect(file.headers.get("content-type")).toBe("application/octet-stream");
    expect(file.headers.get("content-disposition")).toMatch(/^attachment; .*evil%22\.html$/);

    const picture = message.html.match(/src="(\/api\/attachments\/[^"]+)"/)?.[1];
    const shown = await browser.fetch(picture);
    expect(shown.headers.get("content-type")).toBe("image/png");
  });

  it("are closed to everyone else", async () => {
    const { mail } = await withFile();
    const path = `/api/attachments/${mail.messages[0].attachments[0].id}`;
    expect((await app.request(path)).status).toBe(401);
    google = { ...google, email: "eve@gmail.example", sub: "g2" };
    const eve = new Browser();
    await eve.google();
    expect((await eve.fetch(path)).status).toBe(404);
  });
});
