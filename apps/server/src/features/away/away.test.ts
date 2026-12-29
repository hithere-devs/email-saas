import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { openEmbedded } from "../../db";
import { awayTold, mailbox, message, thread, user } from "../../db/schema";
import { FakeGmail } from "../../gmail/fake";
import { gmailService, syncNext } from "../../gmail/sync";
import type { OutgoingMail } from "../../mail/providers";
import { receiveMail } from "../../mail/receive";
import { getFeature, updateFeature } from "../settings";
import { answerNext, endAway, isAway } from "./work";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const maya = { name: "Maya Chen", address: "maya@x.example" };
const to = [{ name: "Sam", address: "sam@s.example" }];
let sent: OutgoingMail[] = [];
const providers = () => ({
  send: async (mail: OutgoingMail) => {
    sent.push(mail);
  },
});
const run = async (now?: Date) => {
  while (await answerNext(db, providers, now));
};
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  sent = [];
  await db.delete(user);
  await db.insert(user).values({ id: "sam", name: "Sam", email: "sam@t.example" });
  await db.insert(mailbox).values({
    id: "box",
    userId: "sam",
    provider: "sample",
    name: "Sam",
    address: "sam@s.example",
    signature: "Sam Rivera",
  });
  await updateFeature(db, "sam", "away", { on: true, settings: { text: "Back on Monday." } });
});
const mail = (from = maya, more = {}) =>
  receiveMail(db, "box", { subject: "Hello", from, to, html: "<p>Can you call me?</p>", ...more });

it("answers a person once, and leaves the conversation as open as it was", async () => {
  const id = await mail();
  await mail();
  await run();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: [maya],
    subject: "Re: Hello",
    text: "Back on Monday.\n\nSam Rivera",
    headers: { "Auto-Submitted": "auto-replied" },
  });
  const [t] = await db.select().from(thread).where(eq(thread.id, id));
  expect(t).toMatchObject({ status: "inbox", lane: "reply", unread: true, messageCount: 2 });
  expect((await db.select().from(message)).filter((m) => m.away)).toHaveLength(1);
  // After some days they may hear it again.
  await mail();
  await run(new Date(Date.now() + 5 * 86_400_000 - 4 * 86_400_000));
  expect(sent).toHaveLength(1);
});

it("never answers programs, newsletters, lists or itself", async () => {
  await mail(maya, { automated: true });
  await mail(maya, { unsubscribeUrl: "https://x.example" });
  await mail({ name: "", address: "no-reply@x.example" });
  await mail({ name: "Sam", address: "sam@s.example" });
  await mail(maya, { to: [{ name: "All", address: "all@x.example" }] });
  await run();
  expect(sent).toEqual([]);
});

it("keeps to the days, the mailboxes and the people that were chosen", async () => {
  const set = (settings: object) => updateFeature(db, "sam", "away", { settings });
  await set({ from: "2099-01-01" });
  await mail();
  await run();
  await set({ from: null, mailboxIds: ["other"] });
  await mail();
  await run();
  await set({ mailboxIds: null, onlyKnown: true });
  await mail();
  await run();
  expect(sent).toEqual([]);
  expect(await db.select().from(awayTold)).toEqual([]);
  await updateFeature(db, "sam", "away", { on: false });
  await mail();
  await run();
  expect(sent).toEqual([]);
});

it("turns itself off after the last day, on the person's clock", async () => {
  const days = { from: "2027-01-04", until: "2027-01-08" };
  expect(isAway(days, "Asia/Kolkata", new Date("2027-01-03T19:00Z"))).toBe("now");
  expect(isAway(days, "UTC", new Date("2027-01-03T19:00Z"))).toBe("later");
  expect(isAway(days, "UTC", new Date("2027-01-08T23:00Z"))).toBe("now");
  await updateFeature(db, "sam", "away", { settings: days });
  await endAway(db, new Date("2027-01-08T12:00Z"));
  expect((await getFeature(db, "sam", "away")).on).toBe(true);
  await endAway(db, new Date("2027-01-09T12:00Z"));
  expect(await getFeature(db, "sam", "away")).toMatchObject({
    on: false,
    settings: { from: null },
  });
});

it("does not take its own answer for one of the person when Gmail shows it again", async () => {
  const gmail = new FakeGmail();
  await db.insert(mailbox).values({
    id: "g",
    userId: "sam",
    provider: "gmail",
    name: "Sam",
    address: "sam@gmail.example",
    historyId: gmail.historyId,
  });
  const sync = () => syncNext(db, () => gmail.client(), new Date(Date.now() + 60_000));
  gmail.deliver({ id: "a", text: "Can you call me?" });
  await sync();
  while (await answerNext(db, () => gmailService(gmail.client())));
  expect(gmail.sent).toHaveLength(1);
  expect(gmail.sent[0]?.raw).toMatch(/Auto-Submitted: auto-replied/i);
  await sync();
  const [t] = await db.select().from(thread).where(eq(thread.mailboxId, "g"));
  expect(t).toMatchObject({ status: "inbox", lane: "reply" });
  expect(gmail.labels("a")).toContain("INBOX");
});
