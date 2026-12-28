import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openEmbedded } from "../db";
import { EMBEDDING_DIMENSIONS, message, outgoing, thread, user } from "../db/schema";
import { cancelQueued, discardDraft, queueDraft, saveDraft, sendDue } from "./outbox";
import { createSampleMailbox } from "./sample";
import { embedPending, searchMail } from "./search";
import { countThreads, getThread, listThreads, updateThreads } from "./threads";
import { getToday } from "./today";

const handle = openEmbedded();
const { db } = handle;
let box = "";
let otherBox = "";

beforeAll(async () => {
  await handle.migrate();
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@test.example" },
    { id: "eve", name: "Eve", email: "eve@test.example" },
  ]);
  box = await createSampleMailbox(db, "sam");
  otherBox = await createSampleMailbox(db, "eve");
});
afterAll(() => handle.close());

const byName = async (userId: string, subject: string) => {
  const hits = await searchMail(db, userId, subject);
  const id = hits.find((hit) => hit.subject === subject)?.threadId;
  if (!id) throw new Error(`No thread called ${subject}`);
  return id;
};
const draft = (extra = {}) => ({
  id: crypto.randomUUID(),
  mailboxId: box,
  to: [{ name: "Maya", address: "maya@northwind.example" }],
  cc: [],
  bcc: [],
  subject: "Hello",
  html: "<p>All good, thanks.</p>",
  track: false,
  ...extra,
});
const past = () => new Date(Date.now() - 1000);
const statusOf = async (id: string) =>
  (await db.select().from(outgoing).where(eq(outgoing.id, id)))[0];

describe("ownership", () => {
  it("hides another person's threads, search results and mailboxes", async () => {
    const theirs = await byName("eve", "Q1 launch plan");
    expect(await getThread(db, "sam", theirs)).toBeNull();
    expect(await updateThreads(db, "sam", [theirs], { status: "trash" })).toEqual([]);
    expect((await getThread(db, "eve", theirs))?.status).toBe("inbox");
    const mine = await searchMail(db, "sam", "launch");
    expect(mine.map((hit) => hit.threadId)).not.toContain(theirs);
  });

  it("refuses drafts in another person's mailbox or thread", async () => {
    expect(await saveDraft(db, "sam", draft({ mailboxId: otherBox }))).toBeNull();
    const theirs = await byName("eve", "Q1 launch plan");
    expect(await saveDraft(db, "sam", draft({ threadId: theirs }))).toBeNull();
  });

  it("does not let anyone overwrite, send, pull back or discard someone else's draft", async () => {
    const mine = draft();
    await saveDraft(db, "sam", mine);
    expect(
      await saveDraft(db, "eve", { ...mine, mailboxId: otherBox, subject: "Changed" }),
    ).toBeNull();
    expect(await queueDraft(db, "eve", mine.id)).toBeNull();
    expect(await discardDraft(db, "eve", mine.id)).toBeNull();
    await queueDraft(db, "sam", mine.id);
    expect(await cancelQueued(db, "eve", mine.id)).toBeNull();
    expect((await statusOf(mine.id))?.subject).toBe("Hello");
    await cancelQueued(db, "sam", mine.id);
  });
});

describe("lanes", () => {
  it("keeps snoozed mail out of its lane until it is due", async () => {
    const id = await byName("sam", "Sunday lunch");
    const before = (await countThreads(db, "sam")).reply.total;
    await updateThreads(db, "sam", [id], { snoozedUntil: new Date(Date.now() + 60_000) });
    expect((await countThreads(db, "sam")).reply.total).toBe(before - 1);
    await updateThreads(db, "sam", [id], { snoozedUntil: past() });
    expect((await countThreads(db, "sam")).reply.total).toBe(before);
  });

  it("shows Today newest first, starting with the budget", async () => {
    const { decisions, followUps, skim } = await getToday(db, "eve");
    expect(decisions.map((card) => card.ask)).toEqual([
      "Approve the $10,500 budget",
      expect.stringContaining("Pick a time to talk"),
      "Choose 30 or 60 days' notice",
      "Say if you're coming and what you'll bring",
    ]);
    expect(followUps).toHaveLength(1);
    for (const lane of ["read", "rest"]) {
      const times = skim.filter((row) => row.lane === lane).map((row) => +row.lastMessageAt);
      expect(times).toEqual(times.toSorted((a, b) => b - a));
    }
  });

  it("marks finished mail read, and gives back what is needed to undo both", async () => {
    const id = await byName("eve", "Q1 launch plan");
    const [before] = await updateThreads(db, "eve", [id], { status: "done" });
    expect(before).toMatchObject({ status: "inbox", unread: true });
    expect(await getThread(db, "eve", id)).toMatchObject({ status: "done", unread: false });
    await updateThreads(db, "eve", [id], { status: "inbox", unread: true });
    expect(await getThread(db, "eve", id)).toMatchObject({ status: "inbox", unread: true });
  });

  it("pages through every thread once, newest first", async () => {
    const start = Date.now() - 900 * 86_400_000;
    await db.insert(thread).values(
      Array.from({ length: 120 }, (_, i) => ({
        mailboxId: otherBox,
        subject: `Old ${i}`,
        people: [],
        status: "done" as const,
        lane: "read" as const,
        // Groups of three share a time, which is where paging usually skips rows.
        lastMessageAt: new Date(start + Math.floor(i / 3) * 1000),
      })),
    );
    const seen: string[] = [];
    let cursor: Awaited<ReturnType<typeof listThreads>>["nextCursor"] = null;
    do {
      const page = await listThreads(db, "eve", { view: "done", cursor });
      seen.push(...page.threads.map((t) => t.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(121);
    expect(new Set(seen).size).toBe(121);
  });
});

describe("sending", () => {
  it("can be pulled back during the undo window", async () => {
    const mail = draft();
    await saveDraft(db, "sam", mail);
    await queueDraft(db, "sam", mail.id);
    await sendDue(db);
    expect((await statusOf(mail.id))?.status).toBe("queued");
    expect(await cancelQueued(db, "sam", mail.id)).toMatchObject({ status: "draft" });
  });

  it("files a reply in its thread and moves on", async () => {
    const id = await byName("sam", "Q1 launch plan");
    const mail = draft({ threadId: id, html: "<p>Approved.</p>" });
    await saveDraft(db, "sam", mail);
    await queueDraft(db, "sam", mail.id, past());
    await sendDue(db);
    const found = await getThread(db, "sam", id);
    expect(found).toMatchObject({ status: "done", messageCount: 4, choices: [] });
    expect(found?.messages.at(-1)).toMatchObject({ outgoing: true, text: "Approved." });
  });

  it("moves a thread to Waiting when the reply asks something", async () => {
    const id = await byName("sam", "Contract renewal, clause 4");
    const mail = draft({ threadId: id, html: "<p>Could you send the final copy?</p>" });
    await saveDraft(db, "sam", mail);
    await queueDraft(db, "sam", mail.id, past());
    await sendDue(db);
    expect(await getThread(db, "sam", id)).toMatchObject({ status: "inbox", lane: "waiting" });
  });

  it("reports a failure and keeps the text", async () => {
    const mail = draft({ to: [{ name: "", address: "x@bounce.example" }] });
    await saveDraft(db, "sam", mail);
    await queueDraft(db, "sam", mail.id, past());
    await sendDue(db);
    expect(await statusOf(mail.id)).toMatchObject({
      status: "failed",
      html: mail.html,
      error: "x@bounce.example does not accept mail.",
    });
    expect(await queueDraft(db, "sam", mail.id)).toMatchObject({ status: "queued" });
    await cancelQueued(db, "sam", mail.id);
  });

  it("sends once when two workers run together", async () => {
    const mail = draft({ subject: "Only once" });
    await saveDraft(db, "sam", mail);
    await queueDraft(db, "sam", mail.id, past());
    let sent = 0;
    const provider = () => ({
      send: async () => {
        sent += 1;
      },
    });
    await Promise.all([sendDue(db, provider), sendDue(db, provider)]);
    expect(sent).toBe(1);
  });

  it("does not resend mail after an interrupted send", async () => {
    const mail = draft();
    await saveDraft(db, "sam", mail);
    await db
      .update(outgoing)
      .set({ status: "sending", claimedAt: new Date(Date.now() - 3_600_000) })
      .where(eq(outgoing.id, mail.id));
    await sendDue(db);
    expect((await statusOf(mail.id))?.status).toBe("failed");
  });
});

describe("search", () => {
  it("finds partial words, names and filters", async () => {
    const subjects = async (query: string) =>
      (await searchMail(db, "sam", query)).map((hit) => hit.subject);
    expect(await subjects("lisb")).toEqual(["Your trip to Lisbon is booked"]);
    expect(await subjects("from:priya has:attachment")).toContain("Invoice 1042");
    expect(await subjects("from:priya invoice")).toEqual(["Invoice 1042"]);
    expect(await subjects("100%_\\' ); drop table")).toEqual([]);
    expect(await subjects("   ")).toEqual([]);
  });

  it("keeps finding mail that is done, but not mail in the trash", async () => {
    const id = await byName("sam", "Winter sale: 30% off lamps");
    const found = async () => (await searchMail(db, "sam", "lamps")).map((hit) => hit.threadId);
    await updateThreads(db, "sam", [id], { status: "done" });
    expect(await found()).toContain(id);
    await updateThreads(db, "sam", [id], { status: "trash" });
    expect(await found()).not.toContain(id);
  });

  it("finds mail by meaning when no word matches", async () => {
    // Stands in for a real model: everything about travel points the same way.
    const embed = async (texts: string[]) =>
      texts.map((text) => {
        const vector = new Array(EMBEDDING_DIMENSIONS).fill(0);
        vector[/flight|lisbon|holiday abroad/i.test(text) ? 0 : 1] = 1;
        return vector;
      });
    while (await embedPending(db, embed));
    const [first] = await searchMail(db, "sam", "holiday abroad", { embed });
    expect(first?.subject).toBe("Your trip to Lisbon is booked");
    expect(await searchMail(db, "sam", "holiday abroad")).toEqual([]);
  });

  it("falls back to words when the embedding model is down", async () => {
    const embed = async () => {
      throw new Error("offline");
    };
    expect(await searchMail(db, "sam", "lisbon", { embed })).toHaveLength(1);
  });
});

it("removes every message when an account is deleted", async () => {
  await db.delete(user).where(eq(user.id, "sam"));
  expect(await db.select().from(message).where(eq(message.subject, "Only once"))).toEqual([]);
  expect(await db.select().from(thread).where(eq(thread.mailboxId, box))).toEqual([]);
});
