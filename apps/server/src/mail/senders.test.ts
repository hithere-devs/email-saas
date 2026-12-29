import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openEmbedded } from "../db";
import { agentTrigger, leftList, mailbox, message, thread, user } from "../db/schema";
import { updateFeature } from "../features/settings";
import { FakeGmail } from "../gmail/fake";
import { gmailService, syncNext } from "../gmail/sync";
import { leaveLists, leaveNext, listLeft, listNewsletters, readMailto } from "./newsletters";
import { findOlder, keepMore } from "./older";
import { receiveMail } from "./receive";
import { searchMail } from "./search";
import { decideSender, listChoices, listNewSenders, tidyHeld } from "./senders";
import { countFolders, countThreads, listThreads, updateThreads } from "./threads";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const to = [{ name: "Sam", address: "sam@s.example" }];
const maya = { name: "Maya Chen", address: "maya@x.example" };
const mail = (from = maya, more: Partial<Parameters<typeof receiveMail>[2]> = {}) =>
  receiveMail(db, "box", { subject: "Hello", from, to, html: "<p>Can you help me?</p>", ...more });
const statusOf = async (id: string) =>
  (await db.select().from(thread).where(eq(thread.id, id)))[0]?.status;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  const box = { provider: "sample" as const, name: "Sam", label: "Work" };
  await db.insert(mailbox).values([
    { ...box, id: "box", userId: "sam", address: "sam@s.example" },
    { ...box, id: "eves", userId: "eve", address: "eve@s.example" },
  ]);
});

describe("blocking", () => {
  it("throws away mail of one person, or of everyone at a place, and says how often", async () => {
    const before = await mail();
    await decideSender(db, "sam", { who: ["maya@x.example"], allow: false, old: true });
    expect(await statusOf(before)).toBe("trash");
    expect(await statusOf(await mail())).toBe("trash");
    expect(await statusOf(await mail({ name: "Omar", address: "omar@x.example" }))).toBe("inbox");
    await decideSender(db, "sam", { who: ["@x.example"], allow: false, to: "spam" });
    expect(await statusOf(await mail({ name: "Omar", address: "Omar@X.example" }))).toBe("spam");
    // One person can still be let in, although everyone else there is kept out.
    await decideSender(db, "sam", { who: ["omar@x.example"], allow: true });
    expect(await statusOf(await mail({ name: "Omar", address: "omar@x.example" }))).toBe("inbox");
    const choices = await listChoices(db, "sam");
    expect(choices.find((c) => c.who === "maya@x.example")?.uses).toBe(1);
    // It is their own choice, and says nothing about the mail of others.
    expect(await listChoices(db, "eve")).toEqual([]);
  });

  it("never blocks the person's own address", async () => {
    await decideSender(db, "sam", { who: ["sam@s.example"], allow: false });
    expect(await listChoices(db, "sam")).toEqual([]);
  });

  it("keeps spam and new senders out of the lanes and out of search", async () => {
    const id = await mail();
    await updateThreads(db, "sam", [id], { status: "spam" });
    expect((await countThreads(db, "sam")).reply.total).toBe(0);
    expect(await searchMail(db, "sam", "help")).toEqual([]);
    expect(await countFolders(db, "sam")).toMatchObject({ spam: 1, held: 0, drafts: 0 });
    expect((await listThreads(db, "sam", { view: "spam" })).threads).toHaveLength(1);
  });
});

describe("new senders", () => {
  beforeEach(() => updateFeature(db, "sam", "screener", { on: true }).then(() => {}));

  it("holds the first mail of someone new until they are let in", async () => {
    const first = await mail();
    const second = await mail(maya, { subject: "Again" });
    expect(await statusOf(first)).toBe("held");
    expect(await listNewSenders(db, "sam")).toMatchObject([
      { address: "maya@x.example", mails: 2, subject: "Again" },
    ]);
    expect(await listNewSenders(db, "eve")).toEqual([]);
    await decideSender(db, "sam", { who: ["maya@x.example"], allow: true });
    expect([await statusOf(first), await statusOf(second)]).toEqual(["inbox", "inbox"]);
    expect(await statusOf(await mail(maya, { subject: "Third" }))).toBe("inbox");
  });

  it("sends mail of someone who was let in to the lane that was chosen", async () => {
    const first = await mail();
    await decideSender(db, "sam", { who: ["maya@x.example"], allow: true, lane: "rest" });
    const next = await mail(maya, { subject: "Next" });
    const lanes = await db.select({ id: thread.id, lane: thread.lane }).from(thread);
    expect(lanes.filter((t) => [first, next].includes(t.id)).map((t) => t.lane)).toEqual([
      "rest",
      "rest",
    ]);
  });

  it("lets in who they wrote to, colleagues, and mail a program sent", async () => {
    const known = await mail({ name: "Lee", address: "lee@y.example" });
    await db.update(thread).set({ status: "inbox" }).where(eq(thread.id, known));
    await db.insert(message).values({
      threadId: known,
      subject: "Hi",
      from: { name: "Sam", address: "sam@s.example" },
      to: [maya],
      sentAt: new Date(),
      outgoing: true,
      html: "x",
      text: "x",
    });
    expect(await statusOf(await mail(maya))).toBe("inbox");
    expect(await statusOf(await mail({ name: "Lee", address: "lee@y.example" }))).toBe("inbox");
    expect(await statusOf(await mail({ name: "Ann", address: "ann@s.example" }))).toBe("inbox");
    const bank = { name: "Bank", address: "codes@bank.example" };
    expect(await statusOf(await mail(bank, { automated: true }))).toBe("inbox");
    const list = { name: "News", address: "hi@news.example" };
    const url = "https://news.example/leave";
    expect(await statusOf(await mail(list, { automated: true, unsubscribeUrl: url }))).toBe("held");
    await updateFeature(db, "sam", "screener", { settings: { newsletters: false } });
    const other = { name: "Shop", address: "hi@shop.example" };
    expect(await statusOf(await mail(other, { unsubscribeUrl: url }))).toBe("inbox");
  });

  it("files what nobody decided about, after some weeks", async () => {
    const id = await mail();
    await tidyHeld(db, "sam", 30);
    expect(await statusOf(id)).toBe("held");
    await tidyHeld(db, "sam", 30, new Date(Date.now() + 31 * 86_400_000));
    expect(await statusOf(id)).toBe("done");
  });
});

describe("Gmail", () => {
  let gmail: FakeGmail;
  const sync = () => syncNext(db, () => gmail.client(), new Date(Date.now() + 60_000));
  const box = async () =>
    (await db.select().from(mailbox).where(eq(mailbox.id, "g")))[0] as typeof mailbox.$inferSelect;
  beforeEach(async () => {
    gmail = new FakeGmail();
    await db.insert(mailbox).values({
      id: "g",
      userId: "sam",
      provider: "gmail",
      name: "Sam",
      address: "sam@gmail.example",
      historyId: gmail.historyId,
    });
  });
  const only = async () => {
    const [t] = await db.select().from(thread).where(eq(thread.mailboxId, "g"));
    return t as typeof thread.$inferSelect;
  };

  it("shows Gmail's spam as spam, and moves mail in and out of it there", async () => {
    gmail.deliver({ id: "a", labels: ["SPAM", "UNREAD"] });
    await sync();
    const t = await only();
    expect(t).toMatchObject({ status: "spam", remoteStatus: "spam" });
    await updateThreads(db, "sam", [t.id], { status: "inbox" });
    await sync();
    expect(gmail.labels("a")).toEqual(expect.arrayContaining(["INBOX"]));
    expect(gmail.labels("a")).not.toContain("SPAM");
    await updateThreads(db, "sam", [t.id], { status: "spam" });
    await sync();
    expect(gmail.labels("a")).toContain("SPAM");
    expect(gmail.labels("a")).not.toContain("INBOX");
    // Marking it done here does not bring it back to the inbox there.
    await updateThreads(db, "sam", [t.id], { status: "done" });
    await sync();
    expect(gmail.labels("a")).toContain("SPAM");
    expect((await only()).status).toBe("done");
  });

  it("leaves mail of a new sender as it is at Gmail while it waits here", async () => {
    await updateFeature(db, "sam", "screener", { on: true });
    gmail.deliver({ id: "a" });
    await sync();
    await sync();
    expect((await only()).status).toBe("held");
    expect(gmail.labels("a")).toEqual(["INBOX", "UNREAD"]);
    // Blocking them moves it to the trash there as well.
    await decideSender(db, "sam", { who: ["maya@x.example"], allow: false });
    await sync();
    expect(gmail.labels("a")).toContain("TRASH");
  });

  it("finds mail that is not here yet, and brings in only that", async () => {
    gmail.deliver({ id: "old", daysAgo: 900, text: "The lease for Rose Street" });
    await db.update(mailbox).set({ historyId: gmail.historyId }).where(eq(mailbox.id, "g"));
    expect(await searchMail(db, "sam", "lease")).toEqual([]);
    const connect = async () => gmailService(gmail.client());
    const asked = await findOlder(db, "sam", { query: "lease from:maya" }, connect);
    expect(asked).toEqual({ asked: 1, silent: [] });
    expect(gmail.requests.find((r) => r.includes("threads?"))).toContain("from%3A%22maya%22");
    expect((await searchMail(db, "sam", "lease"))[0]?.subject).toBe("Subject old");
    // Old mail is not news, so nobody has to read it or answer it now.
    expect(await only()).toMatchObject({ preparedAt: expect.any(Date) });
    const broken = await findOlder(db, "sam", { query: "lease" }, async () => {
      throw new Error("down");
    });
    expect(broken).toEqual({ asked: 1, silent: ["sam@gmail.example"] });
  });

  it("keeps all of the older mail when asked to", async () => {
    gmail.deliver({ id: "old", daysAgo: 900 });
    await db
      .update(mailbox)
      .set({ historyId: gmail.historyId, importDays: 0 })
      .where(eq(mailbox.id, "g"));
    await keepMore(db, await box());
    expect((await box()).syncState).toBe("importing");
    await sync();
    expect((await only()).externalId).toBe("told");
    expect((await box()).syncState).toBe("ready");
  });

  it("asks senders to stop in the way they offer, and leaves the rest to the person", async () => {
    const list = (id: string, headers: Record<string, string>) =>
      gmail.deliver({ id, from: `${id} <hi@${id}.example>`, headers });
    list("one", {
      "List-Unsubscribe": "<https://one.example/u?id=1>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    list("two", { "List-Unsubscribe": "<mailto:leave@two.example?subject=stop&bcc=x@y.example>" });
    list("three", { "List-Unsubscribe": "<https://three.example/u>" });
    await sync();
    const all = await listNewsletters(db, "sam");
    expect(all.map((n) => n.address).sort()).toEqual([
      "hi@one.example",
      "hi@three.example",
      "hi@two.example",
    ]);
    const { left, moved } = await leaveLists(db, "sam", all, "trash");
    expect([left, moved.length]).toEqual([3, 3]);
    const posts: string[] = [];
    const tools = {
      ask: async (url: string) => posts.push(url) && 200,
      connect: async () => gmailService(gmail.client()),
    };
    while (await leaveNext(db, tools));
    expect(posts).toEqual(["https://one.example/u?id=1"]);
    expect(gmail.sent).toHaveLength(1);
    expect(gmail.sent[0]?.raw).toContain("leave@two.example");
    expect(gmail.sent[0]?.raw).not.toContain("x@y.example");
    const states = Object.fromEntries((await listLeft(db, "sam")).map((l) => [l.address, l.state]));
    expect(states).toEqual({
      "hi@one.example": "asked",
      "hi@two.example": "asked",
      "hi@three.example": "page",
    });
    expect(await listNewsletters(db, "sam")).toEqual([]);
    // Nobody can leave a list in someone else's mailbox.
    expect((await leaveLists(db, "eve", all, "trash")).left).toBe(0);
    expect(await db.select().from(leftList).where(eq(leftList.userId, "eve"))).toEqual([]);
  });
});

it("reads only plain addresses to write to", () => {
  expect(readMailto("mailto:a@b.example?subject=Stop%0D%0ABcc:%20c@d.example")).toMatchObject({
    to: "a@b.example",
    subject: "Stop Bcc: c@d.example",
  });
  expect(readMailto("mailto:a@b.example,c@d.example")).toBeNull();
  expect(readMailto("https://x.example")).toBeNull();
});

it("notes new mail for tasks that wait for it, and only for those", async () => {
  const { agentArrival } = await import("../db/schema");
  await mail();
  expect(await db.select().from(agentArrival)).toEqual([]);
  await db.insert(agentTrigger).values({ userId: "sam", task: "Look", words: "help" });
  await mail();
  await receiveMail(db, "eves", { subject: "x", from: maya, to, html: "help" });
  expect(await db.select().from(agentArrival)).toHaveLength(1);
});
