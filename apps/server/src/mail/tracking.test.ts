import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openEmbedded } from "../db";
import { mailbox, tracking, user } from "../db/schema";
import { queueDraft, saveDraft, sendDue } from "./outbox";
import type { OutgoingMail } from "./providers";
import { getThread, listThreads } from "./threads";
import { addTracking, recordClick, recordOpen } from "./tracking";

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
    const result = addTracking(html, "TOKEN", "https://mail.example/");
    expect(result.links.map((l) => l.url)).toEqual([
      "https://a.example/?x=1&y=2",
      "https://b.example",
    ]);
    expect(result.html).toContain('href="https://mail.example/t/TOKEN/0"');
    expect(result.html).toContain('href="mailto:me@x.example"');
    expect(result.html).toContain("https://mail.example/t/TOKEN/open.gif");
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

  it("keeps nothing when sending fails", async () => {
    const before = (await db.select().from(tracking)).length;
    await send(true, true);
    expect(await db.select().from(tracking)).toHaveLength(before);
  });
});
