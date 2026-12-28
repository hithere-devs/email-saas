import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openEmbedded } from "../db";
import { mailbox, tracking, user } from "../db/schema";
import { env } from "../env";
import { queueDraft, saveDraft, sendDue } from "./outbox";
import type { OutgoingMail } from "./providers";
import { getThread, listThreads } from "./threads";
import {
  addTracking,
  canTrack,
  latestNews,
  newToken,
  recordClick,
  recordOpen,
  trackingNews,
  withoutPixels,
} from "./tracking";

const handle = openEmbedded();
const { db } = handle;
const browser = "Mozilla/5.0 (Macintosh) Safari/605";
const later = () => new Date(Date.now() + 60_000);
const html =
  '<p>See <a target="_blank" href="https://a.example/?x=1&amp;y=2">one</a> and <a href="https://b.example">two</a>, or <a href="mailto:me@x.example">write</a>.</p>';

beforeAll(async () => {
  await handle.migrate();
  await db.insert(user).values({ id: "sam", name: "Sam", email: "sam@test.example" });
  await db.insert(mailbox).values({
    id: "box",
    userId: "sam",
    provider: "sample",
    address: "sam@x.example",
    name: "Sam",
  });
});
afterAll(() => handle.close());

async function send(track: boolean, fail = false) {
  const id = crypto.randomUUID();
  const to = [{ name: "Maya", address: "maya@x.example" }];
  await saveDraft(db, "sam", {
    id,
    mailboxId: "box",
    to,
    cc: [],
    bcc: [],
    subject: id,
    html,
    track,
  });
  await queueDraft(db, "sam", id, new Date(Date.now() - 1000));
  const sent: OutgoingMail[] = [];
  await sendDue(db, () => ({
    send: async (mail) => {
      if (fail) throw new Error("no");
      sent.push(mail);
    },
  }));
  const token = sent[0]?.html.match(/\/t\/([\w-]+)\/open\.gif/)?.[1];
  return { mail: sent[0], token };
}
const row = async (token = "") =>
  (await db.select().from(tracking).where(eq(tracking.token, token)))[0];

describe("tracked mail", () => {
  it("rewrites web links only and adds the image", () => {
    const result = addTracking(html, "TOKEN", { url: "https://mail.example/" });
    expect(result.links.map((l) => l.url)).toEqual([
      "https://a.example/?x=1&y=2",
      "https://b.example",
    ]);
    expect(result.html).toContain('href="https://mail.example/t/TOKEN/0"');
    expect(result.html).toContain('href="mailto:me@x.example"');
    expect(result.html).toContain("https://mail.example/t/TOKEN/open.gif");
  });

  it("leaves a link alone when its text is an address, because a mismatch looks like fraud", () => {
    const shown = ["https://a.example/x", "www.a.example", "a.example/page", "<b>a.example</b>"];
    for (const text of shown) {
      const mail = `<a href="https://a.example/x">${text}</a>`;
      expect(addTracking(mail, "T", { url: "https://m.example" }).links, text).toEqual([]);
    }
    const plain = '<a href="https://a.example/x">our plan, see 2.4</a>';
    expect(addTracking(plain, "T", { url: "https://m.example" }).links).toHaveLength(1);
  });

  it("does not count Gmail and scanners that load pictures in advance, but counts Gmail readers", async () => {
    const { token = "" } = await send(true);
    const gmail =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/42.0.2311.135 Safari/537.36 Edge/12.246 Mozilla/5.0";
    for (const userAgent of [gmail, "Barracuda Sentinel (EE)", "curl/8.1", ""])
      await recordOpen(db, token, { userAgent, now: later() });
    expect((await row(token))?.opens).toBe(0);
    const reader =
      "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)";
    await recordOpen(db, token, { userAgent: reader, now: later() });
    expect((await row(token))?.opens).toBe(1);
  });

  it("keeps the history, and tells only the sender what is new", async () => {
    const before = await latestNews(db, "sam");
    const { token = "" } = await send(true);
    const at = [later(), new Date(Date.now() + 120_000)] as const;
    await recordOpen(db, token, { userAgent: browser, now: at[0] });
    await recordClick(db, token, 1, { userAgent: browser, now: at[1] });
    const news = await trackingNews(db, "sam", before);
    expect(news).toMatchObject([
      { kind: "open", at: at[0], to: [{ name: "Maya" }] },
      { kind: "click", at: at[1] },
    ]);
    expect(await trackingNews(db, "eve", 0)).toEqual([]);
    const found = await getThread(db, "sam", news[0]?.threadId ?? "");
    expect(found?.messages[0]?.tracking?.events).toEqual([
      { kind: "open", at: at[0], url: null },
      { kind: "click", at: at[1], url: "https://b.example" },
    ]);
  });

  it("removes our picture from quotes, so reading an answer is not an open", () => {
    const { html: sent } = addTracking("<p>Hi</p>", newToken(), { url: "https://m.example" });
    const quoted = `<p>Yes!</p><blockquote>${sent}</blockquote><img src="https://x.example/logo.png">`;
    expect(withoutPixels(quoted)).toBe(
      '<p>Yes!</p><blockquote><p>Hi</p></blockquote><img src="https://x.example/logo.png">',
    );
  });

  it("leaves mail alone unless the sender asked for tracking", async () => {
    const { mail, token } = await send(false);
    expect(mail?.html).toBe(html);
    expect(token).toBeUndefined();
  });

  it("counts opens and shows them on the conversation, without leaking the token", async () => {
    const { token } = await send(true);
    await recordOpen(db, token as string, { userAgent: browser, now: later() });
    await recordOpen(db, token as string, { userAgent: browser, now: later() });
    const { threads } = await listThreads(db, "sam", { view: "sent" });
    const seen = threads.find((t) => t.seenAt);
    expect(seen?.seenAt).toBeInstanceOf(Date);
    const found = await getThread(db, "sam", seen?.id as string);
    expect(found?.messages[0]).toMatchObject({ html, tracking: { opens: 2 } });
    expect(JSON.stringify(found)).not.toContain(token);
  });

  it("ignores the sender, scanners and apps that load images by themselves", async () => {
    const { token = "" } = await send(true);
    await recordOpen(db, token, { userAgent: browser, userId: "sam", now: later() });
    expect(await row(token)).toMatchObject({ opens: 0, autoLoadedAt: null });
    await recordOpen(db, token, { userAgent: browser });
    await recordOpen(db, token, { userAgent: "Mozilla/5.0", now: later() });
    expect(await row(token)).toMatchObject({ opens: 0, autoLoadedAt: expect.any(Date) });
  });

  it("counts clicks and only ever returns links from the mail", async () => {
    const { token = "" } = await send(true);
    const visit = { userAgent: browser, now: later() };
    await Promise.all([recordClick(db, token, 1, visit), recordClick(db, token, 1, visit)]);
    expect((await row(token))?.links.map((l) => l.clicks)).toEqual([0, 2]);
    expect(await recordClick(db, token, 0, visit)).toBe("https://a.example/?x=1&y=2");
    expect(await recordClick(db, token, 9, visit)).toBeNull();
    expect(await recordClick(db, "guess", 0, visit)).toBeNull();
  });

  it("sends mail as it is while this server has no public address, so no link breaks", async () => {
    const settings = env();
    const before = settings.APP_URL;
    try {
      for (const address of ["http://localhost:3000", "http://192.168.1.5:3000"]) {
        settings.APP_URL = address;
        expect(canTrack()).toBe(false);
        expect((await send(true)).mail?.html).toBe(html);
      }
      Object.assign(settings, {
        TRACKING_URL: "https://relay.example/",
        TRACKING_SECRET: "s".repeat(40),
      });
      expect((await send(true)).mail?.html).toContain("https://relay.example/t/");
    } finally {
      Object.assign(settings, {
        APP_URL: before,
        TRACKING_URL: undefined,
        TRACKING_SECRET: undefined,
      });
    }
  });

  it("keeps nothing when sending fails", async () => {
    const before = (await db.select().from(tracking)).length;
    await send(true, true);
    expect(await db.select().from(tracking)).toHaveLength(before);
  });
});
