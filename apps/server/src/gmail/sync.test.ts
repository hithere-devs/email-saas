import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openEmbedded } from "../db";
import { mailbox, message, outgoing, thread, user } from "../db/schema";
import { sendDue } from "../mail/outbox";
import { gmailProvider } from "../mail/providers";
import { listThreads, updateThreads } from "../mail/threads";
import { answerThread } from "../mail/today";
import { Budget } from "./client";
import { FakeGmail } from "./fake";
import { stateFromLabels, syncNext } from "./sync";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

let gmail: FakeGmail;
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  gmail = new FakeGmail();
  await db.delete(user);
  await db.insert(user).values({ id: "sam", name: "Sam", email: "sam@t.example" });
});

const connect = async () => {
  await db.insert(mailbox).values({
    id: "box",
    userId: "sam",
    provider: "gmail",
    name: "Sam",
    address: "sam@gmail.example",
    historyId: gmail.historyId,
    syncState: "importing",
  });
  for (let i = 0; i < 50 && (await box()).syncState === "importing"; i++) await sync();
};
const box = async () =>
  (await db.select().from(mailbox).where(eq(mailbox.id, "box")))[0] as typeof mailbox.$inferSelect;
const sync = async (budget?: Budget) => {
  await db.update(mailbox).set({ nextSyncAt: null });
  return syncNext(db, () => gmail.client(budget));
};
const find = async (externalId: string) =>
  (
    await db
      .select()
      .from(thread)
      .where(and(eq(thread.mailboxId, "box"), eq(thread.externalId, externalId)))
  )[0] as typeof thread.$inferSelect;
const mails = (threadId: string) =>
  db.select().from(message).where(eq(message.threadId, threadId)).orderBy(asc(message.sentAt));
const change = async (externalId: string, patch: Parameters<typeof updateThreads>[3]) =>
  updateThreads(db, "sam", [(await find(externalId)).id], patch);

describe("importing", () => {
  it("brings in the inbox first, then the rest, and changes nothing in Gmail", async () => {
    for (let i = 0; i < 20; i++) gmail.deliver({ id: `in${i}`, daysAgo: i / 2 });
    for (let i = 0; i < 12; i++) gmail.deliver({ id: `old${i}`, labels: [], daysAgo: 40 + i });
    gmail.deliver({ id: "ancient", labels: [], daysAgo: 200 });
    gmail.deliver({ id: "spam", labels: ["SPAM"] });
    gmail.deliver({ id: "draft", labels: ["DRAFT"] });
    // The user's own question, still in the Gmail inbox.
    gmail.deliver({ id: "q1", threadId: "ask", text: "Hi" });
    gmail.deliver({
      threadId: "ask",
      from: "sam@gmail.example",
      labels: ["SENT"],
      text: "Could you send the draft?",
    });
    const before = new Map([...gmail.messages].map(([id, m]) => [id, [...(m.labelIds ?? [])]]));
    await connect();
    await sync();

    const order = gmail.requests.filter((r) => r.startsWith("GET threads/"));
    expect(order.slice(0, 21).every((r) => /in\d+|ask/.test(r))).toBe(true);
    expect(await db.select().from(thread)).toHaveLength(33);
    expect(await find("tin3")).toMatchObject({ status: "inbox", unread: true });
    expect(await find("told3")).toMatchObject({ status: "done" });
    expect(await find("ask")).toMatchObject({ lane: "waiting", status: "inbox", messageCount: 2 });
    expect(gmail.count("batchModify")).toBe(0);
    for (const [id, labels] of before) expect(gmail.labels(id)).toEqual(labels);
  });

  it("continues where it stopped, and does not fetch anything twice", async () => {
    for (let i = 0; i < 20; i++) gmail.deliver({ id: `in${i}` });
    await db.insert(mailbox).values({
      id: "box",
      userId: "sam",
      provider: "gmail",
      name: "Sam",
      address: "sam@gmail.example",
      historyId: gmail.historyId,
      syncState: "importing",
    });
    await sync();
    expect((await box()).importPageToken).toBe("8");
    gmail.before = (r) =>
      r.startsWith("GET threads?") ? new Response("{}", { status: 400 }) : undefined;
    await sync();
    gmail.before = () => undefined;
    await db.update(mailbox).set({ syncClaimedAt: null });
    while ((await box()).syncState === "importing") await sync();
    expect(await db.select().from(thread)).toHaveLength(20);
    expect(gmail.count("GET threads/")).toBe(20);
  });

  it("leaves room for daily use when Google's limit is near", async () => {
    gmail.deliver();
    const budget = new Budget(1000);
    await db.insert(mailbox).values({
      id: "box",
      userId: "sam",
      provider: "gmail",
      name: "Sam",
      address: "sam@gmail.example",
      historyId: "1",
      syncState: "importing",
    });
    await sync(budget);
    expect(gmail.count("GET threads?")).toBe(0);
    // New mail still arrives.
    expect(await db.select().from(thread)).toHaveLength(1);
  });

  it("does not ask autopilot to read years of filed mail", async () => {
    gmail.deliver({ id: "new" });
    gmail.deliver({ id: "filed", labels: [], daysAgo: 1 });
    gmail.deliver({ id: "stale", daysAgo: 25 });
    await connect();
    expect((await find("tnew")).preparedAt).toBeNull();
    expect((await find("tfiled")).preparedAt).not.toBeNull();
    expect((await find("tstale")).preparedAt).not.toBeNull();
  });
});

describe("changes made in Gmail", () => {
  it("arrive here: new mail, archive, read, star, trash and deletion", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    gmail.deliver({ id: "b", subject: "Fresh", text: "Can you confirm the time?" });
    await sync();
    expect(await find("tb")).toMatchObject({ lane: "reply", ask: "Can you confirm the time?" });

    gmail.relabel(["a"], ["STARRED"], ["UNREAD", "INBOX"]);
    const requests = gmail.requests.length;
    await sync();
    expect(await find("ta")).toMatchObject({ status: "done", unread: false, starred: true });
    // One request for the history, and none for the mail itself.
    expect(gmail.requests.length - requests).toBe(1);

    gmail.relabel(["a"], ["TRASH"], []);
    gmail.erase("b");
    await sync();
    expect((await find("ta")).status).toBe("trash");
    expect(await find("tb")).toBeUndefined();
  });

  it("bring a finished conversation back when someone writes again", async () => {
    gmail.deliver({ id: "a", threadId: "talk" });
    await connect();
    await change("talk", { status: "done", snoozedUntil: new Date(Date.now() + 1e9) });
    await sync();
    gmail.deliver({ id: "b", threadId: "talk", text: "One more thing" });
    await sync();
    expect(await find("talk")).toMatchObject({
      status: "inbox",
      unread: true,
      snoozedUntil: null,
      messageCount: 2,
      preparedAt: null,
    });
  });

  it("bring in mail rescued from spam", async () => {
    gmail.deliver({ id: "s", labels: ["SPAM"] });
    await connect();
    expect(await find("ts")).toBeUndefined();
    gmail.relabel(["s"], ["INBOX"], ["SPAM"]);
    await sync();
    expect(await find("ts")).toMatchObject({ status: "inbox" });
  });

  it("are found again after a break longer than Gmail remembers", async () => {
    gmail.deliver({ id: "a" });
    gmail.deliver({ id: "b" });
    await connect();
    gmail.relabel(["a"], [], ["INBOX"]);
    gmail.deliver({ id: "c" });
    gmail.oldestHistory = 999;
    await sync();
    gmail.oldestHistory = 0;
    while ((await box()).syncState === "importing") await sync();
    expect((await find("ta")).status).toBe("done");
    expect((await find("tb")).status).toBe("inbox");
    expect((await find("tc")).status).toBe("inbox");
  });
});

describe("changes made here", () => {
  it("reach Gmail, and can be undone", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    await change("ta", { status: "done", unread: false, starred: true });
    await sync();
    expect(gmail.labels("a")).toEqual(["STARRED"]);
    await change("ta", { status: "inbox", starred: false });
    await sync();
    expect(gmail.labels("a")).toEqual(["INBOX"]);
    await change("ta", { status: "trash" });
    await sync();
    expect(gmail.labels("a")).toEqual(["TRASH"]);
    await change("ta", { status: "inbox" });
    await sync();
    expect(gmail.labels("a")).toEqual(["INBOX"]);
    // Hearing our own changes back must not start them again.
    const count = gmail.count("batchModify");
    await sync();
    await sync();
    expect(gmail.count("batchModify")).toBe(count);
    expect((await find("ta")).status).toBe("inbox");
  });

  it("never file a message that arrived a moment ago and nobody has seen", async () => {
    gmail.deliver({ id: "a", threadId: "talk" });
    await connect();
    await change("talk", { status: "done", unread: false });
    gmail.deliver({ id: "b", threadId: "talk", text: "Wait, please read this" });
    await sync();
    expect(gmail.labels("a")).toEqual([]);
    expect(gmail.labels("b")).toEqual(["INBOX", "UNREAD"]);
    expect(await find("talk")).toMatchObject({ status: "inbox", unread: true });
  });

  it("stay local for lanes and snoozing", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    await change("ta", { lane: "waiting", snoozedUntil: new Date(Date.now() + 1e8) });
    await sync();
    expect(gmail.count("batchModify")).toBe(0);
  });

  it("survive Gmail being busy", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    let failures = 2;
    gmail.before = (r) =>
      r.includes("batchModify") && failures-- > 0 ? new Response("{}", { status: 429 }) : undefined;
    await change("ta", { status: "done" });
    await sync();
    expect(gmail.labels("a")).toEqual(["UNREAD"]);
  });
});

describe("sending", () => {
  const reply = async (text: string) => {
    await answerThread(db, "sam", { threadId: (await find("talk")).id, text });
    await db.update(outgoing).set({ sendAt: new Date(0) });
    await sendDue(db, () => gmailProvider(gmail.client()));
  };

  it("replies inside the conversation, files it, and never shows it twice", async () => {
    gmail.deliver({ id: "a", threadId: "talk", headers: { References: "<first@x>" } });
    await connect();
    await reply("All good.");
    await sync();
    await sync();
    const raw = Buffer.from(gmail.sent[0]?.raw ?? "", "base64url").toString();
    expect(gmail.sent[0]?.threadId).toBe("talk");
    expect(raw).toContain("In-Reply-To: <a@x.example>");
    expect(raw).toContain("References: <first@x> <a@x.example>");
    const found = await find("talk");
    expect(found).toMatchObject({ status: "done", messageCount: 2 });
    expect((await mails(found.id)).map((m) => m.text)).toEqual(["Hello", "All good."]);
    expect(gmail.labels("a")).toEqual([]);
  });

  it("keeps one copy when syncing sees the message first", async () => {
    gmail.deliver({ id: "a", threadId: "talk" });
    await connect();
    await answerThread(db, "sam", { threadId: (await find("talk")).id, text: "All good." });
    await db.update(outgoing).set({ sendAt: new Date(0) });
    await sendDue(db, () => ({
      send: async (mail) => {
        const receipt = await gmailProvider(gmail.client()).send(mail);
        await sync();
        return receipt;
      },
    }));
    await sync();
    const found = await find("talk");
    expect(found.messageCount).toBe(2);
    expect((await mails(found.id)).map((m) => m.text)).toEqual(["Hello", "All good."]);
  });

  it("waits here after a question, without moving anything in Gmail", async () => {
    gmail.deliver({ id: "a", threadId: "talk", labels: ["INBOX"] });
    await connect();
    await reply("Could you send the draft?");
    await sync();
    expect(await find("talk")).toMatchObject({ lane: "waiting", status: "inbox" });
    expect(gmail.labels("a")).toEqual(["INBOX"]);
    const { threads } = await listThreads(db, "sam", { view: "waiting" });
    expect(threads).toHaveLength(1);
  });

  it("is never repeated by itself, because the first try may have worked", async () => {
    gmail.deliver({ id: "a", threadId: "talk" });
    await connect();
    gmail.before = (r) =>
      r.includes("messages/send") ? new Response("{}", { status: 503 }) : undefined;
    await reply("Once only.");
    expect(gmail.count("messages/send")).toBe(1);
    expect((await db.select().from(outgoing))[0]).toMatchObject({ status: "failed" });
  });
});

describe("losing access", () => {
  it("asks the person to connect again and stops trying", async () => {
    gmail.deliver();
    await connect();
    gmail.before = () => new Response("{}", { status: 401 });
    await sync();
    expect((await box()).syncState).toBe("reconnect");
    expect(await sync()).toBe(false);
  });

  it("waits longer after each other failure", async () => {
    await connect();
    gmail.before = () => new Response("{}", { status: 400 });
    await sync();
    expect(await box()).toMatchObject({ syncState: "ready", syncFailures: 1, syncClaimedAt: null });
    gmail.before = () => undefined;
    await sync();
    expect((await box()).syncFailures).toBe(0);
  });
});

it("works out the state of a conversation from its labels", () => {
  expect(stateFromLabels([["INBOX"], ["SENT"]]).status).toBe("inbox");
  expect(stateFromLabels([["SENT"], []]).status).toBe("done");
  expect(stateFromLabels([["TRASH"], ["TRASH"]]).status).toBe("trash");
  expect(stateFromLabels([["TRASH", "UNREAD"], ["INBOX"]])).toMatchObject({
    status: "inbox",
    unread: false,
  });
});
