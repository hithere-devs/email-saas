import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nudgeNext, prepareNext } from "../ai/autopilot";
import { openEmbedded } from "../db";
import { mailbox, message, outgoing, thread, user } from "../db/schema";
import { setArchiveOnDone } from "../mail/access";
import { listActivity, saveRule, undoActivity } from "../mail/autopilot-rules";
import { sendDue } from "../mail/outbox";
import { gmailProvider } from "../mail/providers";
import { listThreads, updateThreads } from "../mail/threads";
import { answerThread, getToday } from "../mail/today";
import { fakeModel } from "../test-model";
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
const archiving = (on = true) => setArchiveOnDone(db, "sam", "box", on);
/** Pretends Gmail has forgotten what changed, so everything is looked at again. */
const checkEverything = async () => {
  gmail.oldestHistory = 999;
  await sync();
  gmail.oldestHistory = 0;
  while ((await box()).syncState === "importing") await sync();
};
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
      to: "maya@x.example",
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
    gmail.deliver({ id: "asking", daysAgo: 25, text: "Can you confirm the budget?" });
    await connect();
    expect((await find("tnew")).preparedAt).toBeNull();
    expect((await find("tfiled")).preparedAt).not.toBeNull();
    expect((await find("tstale")).preparedAt).not.toBeNull();
    // Old mail that seems to want something is read, because Today would show it.
    expect(await find("tasking")).toMatchObject({ lane: "reply", preparedAt: null });
  });
});

describe("mail that only looks like it wants something", () => {
  const b64 = (text: string) => Buffer.from(text).toString("base64url");

  it("does not reach Today: a login notice, a calendar invitation and a note to yourself", async () => {
    gmail.deliver({
      id: "login",
      from: "X <x@login.example>",
      subject: "New login to X",
      text: "We noticed a login from a new device. Was this you? Can you confirm it?",
      headers: { "Feedback-ID": "1:login:x" },
      daysAgo: 24,
    });
    // Google sends these in the name of the person who invites.
    gmail.deliver({
      id: "meeting",
      subject: "Invitation: Import review",
      headers: { Sender: "Google Calendar <calendar-notification@google.example>" },
      payload: {
        mimeType: "multipart/alternative",
        parts: [
          {
            mimeType: "text/plain",
            body: { data: b64("Import review, 3 November. Going? Please reply for sam@.") },
          },
          {
            mimeType: "text/calendar",
            headers: [{ name: "Content-Type", value: "text/calendar; method=REQUEST" }],
            body: { data: b64("BEGIN:VCALENDAR") },
          },
        ],
      },
      daysAgo: 55,
    });
    for (const daysAgo of [5, 40])
      gmail.deliver({
        id: `self${daysAgo}`,
        from: "Sam <sam@gmail.example>",
        labels: ["SENT", "INBOX"],
        text: "Can you check the lease?",
        daysAgo,
      });
    gmail.deliver({ id: "real", text: "Can you check the lease?", daysAgo: 24 });
    await connect();
    expect(await find("tlogin")).toMatchObject({ lane: "read", ask: null });
    expect(await find("tmeeting")).toMatchObject({ lane: "read", ask: null });
    expect(await find("tself5")).toMatchObject({ lane: "read", status: "inbox", people: [] });
    expect(await nudgeNext(db, null)).toBe(false);
    const { decisions, followUps } = await getToday(db, "sam");
    expect(decisions.map((card) => card.latest.text)).toEqual(["Can you check the lease?"]);
    expect(decisions[0]?.latest.outgoing).toBe(false);
    expect(followUps).toEqual([]);
  });

  it("is filed again, not moved into Gmail's inbox, when sent mail turns out to need no answer", async () => {
    gmail.deliver({
      id: "sent",
      from: "Sam <sam@gmail.example>",
      to: "maya@x.example",
      labels: ["SENT"],
      text: "All done. Who would have thought?",
    });
    await connect();
    expect(await find("tsent")).toMatchObject({ lane: "waiting", status: "inbox" });
    const { model } = fakeModel([
      {
        lane: "read",
        ask: null,
        summary: "You finished it.",
        dueSaid: null,
        dueAt: null,
        choices: [],
        rules: [],
      },
    ]);
    await prepareNext(db, model);
    await sync();
    expect(await find("tsent")).toMatchObject({ lane: "read", status: "done" });
    expect(gmail.labels("sent")).toEqual(["SENT"]);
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

describe("marking done", () => {
  const INBOX = ["INBOX"];

  it("keeps mail in Gmail's inbox, marked read, and stays done here", async () => {
    gmail.deliver({ id: "a" });
    gmail.deliver({ id: "b" });
    await connect();
    await change("ta", { status: "done" });
    await sync();
    expect(gmail.labels("a")).toEqual(INBOX);
    expect(gmail.labels("b")).toEqual(["INBOX", "UNREAD"]);

    const count = gmail.count("batchModify");
    await sync();
    gmail.relabel(["a"], ["STARRED"], []);
    await sync();
    await checkEverything();
    expect(await find("ta")).toMatchObject({ status: "done", unread: false, starred: true });
    expect(gmail.count("batchModify")).toBe(count);
    expect(gmail.labels("a")).toEqual(["INBOX", "STARRED"]);
  });

  it("can be undone, before and after Gmail has heard of it", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    for (const wait of [false, true]) {
      const [before] = await change("ta", { status: "done" });
      if (wait) await sync();
      expect((await find("ta")).unread).toBe(false);
      await change("ta", { status: before?.status, unread: before?.unread });
      await sync();
      expect(await find("ta")).toMatchObject({ status: "inbox", unread: true });
      expect(gmail.labels("a")).toEqual(["INBOX", "UNREAD"]);
    }
  });

  it("ends when someone writes again, and follows what is done in Gmail", async () => {
    gmail.deliver({ id: "a", threadId: "talk" });
    await connect();
    await change("talk", { status: "done" });
    await sync();
    gmail.deliver({ id: "b", threadId: "talk", text: "One more thing" });
    await sync();
    expect(await find("talk")).toMatchObject({ status: "inbox", unread: true });

    await change("talk", { status: "done" });
    await sync();
    gmail.relabel(["a", "b"], [], INBOX);
    await sync();
    expect(await find("talk")).toMatchObject({ status: "done", remoteStatus: "done" });
    // Moving it back adds the inbox, because Gmail no longer has it there.
    await change("talk", { status: "inbox" });
    await sync();
    expect(gmail.labels("a")).toEqual(INBOX);
  });

  it("still moves to the trash, and comes back out of it to the inbox", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    await change("ta", { status: "done" });
    await sync();
    const [before] = await change("ta", { status: "trash" });
    await sync();
    expect(gmail.labels("a")).toEqual(["TRASH"]);
    await change("ta", { status: before?.status });
    await sync();
    expect(gmail.labels("a")).toEqual(INBOX);
    await sync();
    expect((await find("ta")).status).toBe("done");
  });

  it("by a rule does the same, and undoing the rule restores both", async () => {
    await connect();
    await saveRule(db, "sam", {
      text: "Mark mail from Maya done",
      fromAddress: "maya@x.example",
      action: { status: "done" },
      applyTo: [],
    });
    gmail.deliver({ id: "a" });
    await sync();
    await sync();
    expect(await find("ta")).toMatchObject({ status: "done", unread: false });
    expect(gmail.labels("a")).toEqual(INBOX);
    const [entry] = await listActivity(db, "sam");
    await undoActivity(db, "sam", entry?.id as string);
    await sync();
    expect(await find("ta")).toMatchObject({ status: "inbox", unread: true });
    expect(gmail.labels("a")).toEqual(["INBOX", "UNREAD"]);
  });

  it("archives only what is finished after that was chosen", async () => {
    gmail.deliver({ id: "before" });
    gmail.deliver({ id: "after" });
    await connect();
    await change("tbefore", { status: "done" });
    await sync();
    await archiving();
    await change("tafter", { status: "done" });
    // Later changes to older done mail do not archive it either.
    await change("tbefore", { starred: true });
    await sync();
    await checkEverything();
    await sync();
    expect(gmail.labels("before")).toEqual(["INBOX", "STARRED"]);
    expect(gmail.labels("after")).toEqual([]);
    for (const id of ["tbefore", "tafter"]) expect((await find(id)).status).toBe("done");
  });

  it("archives nothing more once that is turned off", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    await archiving();
    await change("ta", { status: "done" });
    await archiving(false);
    await sync();
    expect(gmail.labels("a")).toEqual(INBOX);
  });
});

describe("changes made here, when done archives", () => {
  it("reach Gmail, and can be undone", async () => {
    gmail.deliver({ id: "a" });
    await connect();
    await archiving();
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
    await archiving();
    await change("talk", { status: "done" });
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
    await archiving();
    let failures = 2;
    gmail.before = (r) =>
      r.includes("batchModify") && failures-- > 0 ? new Response("{}", { status: 429 }) : undefined;
    await change("ta", { status: "done" });
    await sync();
    expect(gmail.labels("a")).toEqual([]);
  });
});

describe("sending", () => {
  const reply = async (text: string) => {
    await answerThread(db, "sam", { threadId: (await find("talk")).id, text });
    await db.update(outgoing).set({ sendAt: new Date(0) });
    await sendDue(db, () => gmailProvider(gmail.client()));
  };

  it("keeps answered mail in Gmail's inbox, marked read, unless done archives", async () => {
    gmail.deliver({ id: "a", threadId: "talk" });
    await connect();
    await reply("All good.");
    await sync();
    await sync();
    expect(await find("talk")).toMatchObject({ status: "done", unread: false });
    expect(gmail.labels("a")).toEqual(["INBOX"]);
  });

  it("replies inside the conversation, files it, and never shows it twice", async () => {
    gmail.deliver({ id: "a", threadId: "talk", headers: { References: "<first@x>" } });
    await connect();
    await archiving();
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
