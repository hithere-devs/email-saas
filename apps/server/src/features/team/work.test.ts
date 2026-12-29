import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { workNext } from "../../agent/run";
import { startTask } from "../../agent/tasks";
import { appRouter } from "../../api/router";
import { openEmbedded } from "../../db";
import {
  agentCall,
  feature,
  mailbox,
  message,
  outgoing,
  type Role,
  teamCase,
  teamEvent,
  teamMember,
  teamShare,
  thread,
  user,
} from "../../db/schema";
import { sendDue } from "../../mail/outbox";
import type { MailProvider, OutgoingMail } from "../../mail/providers";
import { receiveMail } from "../../mail/receive";
import { fakeAgent, fakeModel } from "../../test-model";
import { tell } from "../phone/tell";
import { fits, handOut, handOutNow, remind } from "./hand";
import { updateShare } from "./invite";
import { waitedSince } from "./late";
import type { ShareSettings } from "./share";
import { mentionsIn } from "./work";

vi.mock("../phone/tell", () => ({ tell: vi.fn(async () => {}) }));
const chat = vi.hoisted(() => ({ model: null as unknown }));
vi.mock("../../ai/model", async (load) => ({
  ...(await load<typeof import("../../ai/model")>()),
  chatModel: () => chat.model,
}));

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const maya = { name: "Maya Chen", address: "maya@x.example" };
const to = [{ name: "Support", address: "help@s.example" }];
const told = vi.mocked(tell);
const news = () => told.mock.calls.map(([, who, { title }]) => `${who}: ${title}`);
const names = { ana: "Ana Lima", ben: "Ben Okoro", cleo: "Cleo Park", dan: "Dan Roth" };
type Who = keyof typeof names;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  told.mockClear();
  chat.model = null;
  await db.delete(user);
  const all = Object.entries(names);
  await db.insert(user).values(all.map(([id, name]) => ({ id, name, email: `${id}@t.example` })));
  await db.insert(feature).values(all.map(([userId]) => ({ userId, name: "team", on: true })));
  await db.insert(mailbox).values({
    id: "box",
    userId: "ana",
    provider: "sample",
    name: "Support",
    label: "Support",
    address: "help@s.example",
    signature: "The support team",
  });
  await db.insert(teamShare).values({ mailboxId: "box", handSince: new Date(0) });
  const roles: [Who, Role | "own"][] = [
    ["ana", "own"],
    ["ben", "answer"],
    ["cleo", "answer"],
    ["dan", "read"],
  ];
  await db.insert(teamMember).values(
    roles.map(([userId, role]) => ({
      mailboxId: "box",
      userId,
      role,
      joinedAt: new Date(Date.now() - 86_400_000),
    })),
  );
});

const as = (who: Who) =>
  appRouter.createCaller({ db, user: { id: who, name: names[who], email: "" } as never });
const mail = async (subject = "Refund", extra: Partial<Parameters<typeof receiveMail>[2]> = {}) => {
  const id = await receiveMail(db, "box", {
    subject,
    from: maya,
    to,
    html: "<p>Can you refund me?</p>",
    ...extra,
  });
  return id;
};
const agree = (settings: Partial<ShareSettings>) => updateShare(db, "box", settings);
const holder = async (threadId: string) =>
  (await db.select().from(teamCase).where(eq(teamCase.threadId, threadId)))[0]?.assignedTo ?? null;
const threadNow = async (id: string) =>
  (await db.select().from(thread).where(eq(thread.id, id)))[0] as typeof thread.$inferSelect;
/** Sends whatever is due, and keeps what left. */
async function post() {
  const left: OutgoingMail[] = [];
  const provider: MailProvider = { send: async (m) => void left.push(m) };
  await db
    .update(outgoing)
    .set({ sendAt: new Date(0) })
    .where(eq(outgoing.status, "queued"));
  await sendDue(db, () => provider);
  return left;
}
const answer = (who: Who, threadId: string, text = "Yes, done.") =>
  as(who).answer({ threadId, text });

it("keeps what each person read and starred apart, unless they agreed otherwise", async () => {
  const id = await mail();
  await as("ben").updateThreads({ ids: [id], patch: { unread: false, starred: true } });
  expect(await as("ben").thread({ id })).toMatchObject({ unread: false, starred: true });
  expect(await as("cleo").thread({ id })).toMatchObject({ unread: true, starred: false });
  expect((await threadNow(id)).unread).toBe(true);
  expect((await as("ben").counts()).reply.unread).toBe(0);
  expect((await as("cleo").counts()).reply.unread).toBe(1);
  expect((await as("ben").threads({ view: "starred" })).threads).toHaveLength(1);
  expect((await as("cleo").threads({ view: "starred" })).threads).toHaveLength(0);
  expect(await as("ben").search({ query: "is:unread refund" })).toHaveLength(0);
  // Mail that comes in later is new again.
  await mail("Refund", { threadId: id });
  expect(await as("ben").thread({ id })).toMatchObject({ unread: true });
  // Marking it unread works as well, and so does undoing.
  await as("ben").updateThreads({ ids: [id], patch: { unread: false } });
  const [before] = await as("ben").updateThreads({ ids: [id], patch: { unread: true } });
  expect(before).toMatchObject({ unread: false });
  expect(await as("ben").thread({ id })).toMatchObject({ unread: true });

  await agree({ reads: "shared" });
  await as("ben").updateThreads({ ids: [id], patch: { unread: false } });
  expect(await as("cleo").thread({ id })).toMatchObject({ unread: false });
  // Who can only read never changes it for the others.
  await as("dan").updateThreads({ ids: [id], patch: { starred: true, status: "done" } });
  expect(await threadNow(id)).toMatchObject({ starred: false, status: "inbox" });
  expect(await as("dan").thread({ id })).toMatchObject({ starred: true });
});

it("gives conversations to people, tells them, and writes down who did what", async () => {
  const id = await mail();
  expect(await as("ben").team.assign({ threadIds: [id], to: "cleo" })).toEqual({ changed: 1 });
  expect(news()).toEqual(["cleo: Ben Okoro gave you a conversation"]);
  expect((await as("cleo").team.list({ tab: "mine" })).threads.map((t) => t.id)).toEqual([id]);
  expect((await as("ben").team.list({ tab: "mine" })).threads).toEqual([]);
  await expect(as("ben").team.assign({ threadIds: [id], to: "dan" })).rejects.toThrow("only read");
  await expect(as("ben").team.assign({ threadIds: [id], to: "nope" })).rejects.toThrow("not work");
  await as("cleo").team.setState({ threadId: id, state: "waiting" });
  expect(await threadNow(id)).toMatchObject({ status: "inbox", lane: "waiting" });
  // The Done button and the state are the same thing.
  await as("cleo").updateThreads({ ids: [id], patch: { status: "done" } });
  const seen = await as("dan").team.conversation({ threadId: id });
  expect(seen).toMatchObject({ state: "closed", assignedTo: "cleo", right: "read" });
  expect(seen?.events.map((e) => [e.name, e.deed, e.detail])).toEqual([
    ["Ben Okoro", "given", "Cleo Park"],
    ["Cleo Park", "state", "waiting"],
    ["Cleo Park", "state", "closed"],
  ]);
  const { people } = await as("ana").team.numbers();
  expect(people.find((p) => p.id === "cleo")).toMatchObject({ open: 0, waiting: 0 });
});

it("asks in Today about your own mail and what nobody has, or as you choose", async () => {
  const [mine, theirs, free] = [await mail("Mine"), await mail("Theirs"), await mail("Free")];
  await as("ben").team.assign({ threadIds: [mine], to: "ben" });
  await as("ben").team.assign({ threadIds: [theirs], to: "cleo" });
  const asked = async () => (await as("ben").today()).decisions.map((d) => d.subject).sort();
  expect(await asked()).toEqual(["Free", "Mine"]);
  await as("ben").updateFeature({ name: "team", settings: { today: "mine" } });
  expect(await asked()).toEqual(["Mine"]);
  await as("ben").updateFeature({ name: "team", settings: { today: "all" } });
  expect(await asked()).toEqual(["Free", "Mine", "Theirs"]);
  expect((await as("dan").today()).decisions).toEqual([]);
  expect((await as("cleo").thread({ id: free })).id).toBe(free);
});

it("keeps notes inside, and finds the people they name", async () => {
  const people = [
    { userId: "1", name: "Ana Lima" },
    { userId: "2", name: "Ana Maria Costa" },
    { userId: "3", name: "Ben" },
  ];
  expect(mentionsIn("@Ana Maria Costa and @ben, look", people)).toEqual(["2", "3"]);
  // Two people are called Ana, so the first name alone says nothing.
  expect(mentionsIn("@Ana? or ben@x.example, @Benjamin", people)).toEqual([]);

  const id = await mail();
  await as("ben").team.note({ threadId: id, text: "@Cleo do you know her?" });
  expect(news()).toEqual(["cleo: Ben Okoro wrote you a note"]);
  expect((await as("cleo").team.numbers()).tabs.mentions).toBe(1);
  await as("cleo").team.present({ threadId: id, doing: "reading" });
  expect((await as("cleo").team.numbers()).tabs.mentions).toBe(0);
  const seen = await as("cleo").team.conversation({ threadId: id });
  expect(seen?.notes).toMatchObject([{ name: "Ben Okoro", mine: false, mentions: ["cleo"] }]);
  const note = seen?.notes[0]?.id as string;
  await expect(as("cleo").team.changeNote({ id: note, text: "x" })).rejects.toThrow("no longer");
  await as("ben").team.changeNote({ id: note, text: "Never mind" });
  expect((await as("ben").team.conversation({ threadId: id }))?.notes[0]?.text).toBe("Never mind");
  // Notes are never part of mail that leaves, nor of what the answer is written from.
  await answer("ben", id);
  expect(JSON.stringify(await post())).not.toContain("Never mind");
  await agree({ readersNote: false });
  await expect(as("dan").team.note({ threadId: id, text: "Hi" })).rejects.toThrow("no longer");
});

it("warns before a second answer while someone else is busy with it", async () => {
  const id = await mail();
  const clash = (who: Who) => as(who).team.clash({ threadId: id });
  expect(await clash("ben")).toBeNull();
  await as("cleo").team.present({ threadId: id, doing: "answering" });
  expect(await clash("ben")).toMatchObject({ name: "Cleo Park", doing: "answering" });
  expect(await clash("cleo")).toBeNull();
  await as("cleo").team.present({ threadId: id, doing: null });
  expect(await clash("ben")).toBeNull();
  await answer("cleo", id);
  expect(await clash("ben")).toMatchObject({ name: "Cleo Park", doing: "answered" });
  await post();
  expect(await clash("ben")).toMatchObject({ name: "Cleo Park", doing: "answered" });
  await agree({ warn: false });
  expect(await clash("ben")).toBeNull();
});

it("shows who is there right now, and hides reading for those who want that", async () => {
  const id = await mail();
  await as("cleo").team.present({ threadId: id, doing: "reading" });
  const there = async () => (await as("ben").team.conversation({ threadId: id }))?.present;
  expect(await there()).toEqual([{ userId: "cleo", name: "Cleo Park", doing: "reading" }]);
  await as("cleo").updateFeature({ name: "team", settings: { showReading: false } });
  await as("cleo").team.present({ threadId: id, doing: "reading" });
  expect(await there()).toEqual([]);
});

it("puts the right name and signature on answers, and notes who sent them", async () => {
  const id = await mail();
  await as("ben").team.updateMe({ mailboxId: "box", signature: "Ben from support" });
  await answer("ben", id);
  let [left] = await post();
  expect(left?.from.name).toBe("Support");
  expect(left?.html).toContain("The support team");

  await agree({ names: "person", signatures: "person", afterAnswer: "closed" });
  expect((await as("ben").mailboxes())[0]).toMatchObject({ signature: "Ben from support" });
  await answer("ben", id);
  [left] = await post();
  expect(left?.from).toEqual({ name: "Ben Okoro", address: "help@s.example" });
  expect(left?.html).toContain("Ben from support");
  expect(await threadNow(id)).toMatchObject({ status: "done" });

  await agree({ names: "both" });
  await answer("cleo", id);
  [left] = await post();
  expect(left?.from.name).toBe("Cleo Park (Support)");
  // The first one to answer has it from then on.
  expect(await holder(id)).toBe("ben");
  const sentBy = async (who: Who) =>
    (await as(who).thread({ id })).messages.filter((m) => m.outgoing).map((m) => m.sentBy);
  expect(await sentBy("dan")).toEqual(["Ben Okoro", "Ben Okoro", "Cleo Park"]);
  expect(await sentBy("ben")).toEqual([null, null, "Cleo Park"]);
  const { people } = await as("ana").team.numbers();
  expect(people.find((p) => p.id === "ben")).toMatchObject({ answered: 2 });
});

it("lets mail leave only after a yes, however it was put on its way", async () => {
  await agree({ approval: true });
  const id = await mail();
  const sent = await answer("ben", id);
  expect(sent.held).toBe(true);
  expect(news()).toEqual(["ana: Ben Okoro asks you to check an answer"]);
  expect(await post()).toEqual([]);
  // Somebody puts it on its way behind the back of the rules. It still waits.
  await db.update(outgoing).set({ status: "queued", sendAt: new Date(0) });
  expect(await post()).toEqual([]);
  expect((await db.select().from(outgoing))[0]?.status).toBe("held");

  expect(await as("ben").team.approvals()).toEqual([]);
  expect(await as("cleo").team.approvals()).toEqual([]);
  const [asked] = await as("ana").team.approvals();
  expect(asked).toMatchObject({ by: "Ben Okoro", subject: "Re: Refund" });
  await expect(as("ben").team.decide({ id: sent.id, yes: true })).rejects.toThrow("no longer");
  await as("ana").team.decide({ id: sent.id, yes: false, note: "Say sorry first" });
  expect((await as("ben").outgoing())[0]).toMatchObject({
    status: "draft",
    refusedWith: "Say sorry first",
  });

  // A yes is for the words as they are. Taking it back and sending again asks again.
  await as("ben").send({ id: sent.id });
  await as("ana").team.decide({ id: sent.id, yes: true });
  await as("ben").unsend({ id: sent.id });
  expect((await as("ben").send({ id: sent.id })).held).toBe(true);
  expect(await post()).toEqual([]);
  await agree({ approvers: "anyone" });
  await as("cleo").team.decide({ id: sent.id, yes: true });
  expect(await post()).toHaveLength(1);
  // People who manage the mailbox need nobody.
  expect((await answer("ana", id)).held).toBe(false);
});

it("does not send for someone who lost the right in the meantime", async () => {
  const id = await mail();
  await answer("ben", id);
  await db.update(feature).set({ on: false }).where(eq(feature.userId, "ana"));
  expect(await post()).toEqual([]);
  expect((await db.select().from(outgoing))[0]).toMatchObject({
    status: "failed",
    error: "You can no longer send from this mailbox.",
  });
});

it("fits lines about senders, addresses and words", () => {
  const letter = {
    from: maya,
    to: [{ name: "", address: "us+billing@s.example" }],
    cc: [],
    subject: "Invoice 12",
    text: "Please pay it",
  };
  const matches = (kind: "from" | "to" | "words", value: string) =>
    fits({ kind, value, userId: "x" }, letter);
  expect(matches("from", "@X.example")).toBe(true);
  expect(matches("from", "ample")).toBe(false);
  expect(matches("to", "billing")).toBe(true);
  expect(matches("words", "pay invoice")).toBe(true);
  expect(matches("words", "pay refund")).toBe(false);
});

it("hands new mail out in turn, and by its lines first", async () => {
  await agree({
    hand: "turn",
    rules: [{ kind: "words", value: "invoice", userId: "cleo" }],
  });
  await db.update(teamShare).set({ handSince: new Date(0) });
  const ids = [await mail("One"), await mail("Two"), await mail("Three"), await mail("Four")];
  const bill = await mail("Your invoice");
  await handOut(db);
  // Dan can only read, so he gets nothing.
  expect(await Promise.all(ids.map(holder))).toEqual(["ana", "ben", "cleo", "ana"]);
  expect(await holder(bill)).toBe("cleo");
  expect(news()).toHaveLength(5);
  // Doing it again changes nothing.
  told.mockClear();
  await handOut(db);
  expect(news()).toEqual([]);
});

it("gives it to whoever has the least, at work and not away", async () => {
  await agree({ hand: "least" });
  await db.update(teamShare).set({ handSince: new Date(0) });
  await db.update(teamMember).set({ takes: false }).where(eq(teamMember.userId, "ana"));
  const old = await mail("Old");
  await as("ben").team.assign({ threadIds: [old], to: "ben" });
  const next = await mail("Next");
  await handOut(db);
  expect(await holder(next)).toBe("cleo");

  // Cleo is away, so new mail in her conversation goes to someone else.
  await as("cleo").team.updateMe({
    mailboxId: "box",
    awayUntil: new Date(Date.now() + 86_400_000),
  });
  await mail("Next", { threadId: next, sentAt: new Date(Date.now() + 1000) });
  await handOut(db);
  expect(await holder(next)).toBe("ben");

  // Outside everyone's hours it waits, or goes to someone anyway.
  const hours = { days: [], from: 9, to: 17 };
  await db.update(teamMember).set({ hours, awayUntil: null });
  const night = await mail("Night");
  await handOut(db);
  expect(await holder(night)).toBeNull();
  await agree({ outside: "anyway" });
  await handOut(db);
  expect(await holder(night)).not.toBeNull();
});

it("leaves old mail and newsletters alone, until someone asks for all of it", async () => {
  await db.update(teamShare).set({ handSince: new Date() });
  const old = await mail("Old", { sentAt: new Date(Date.now() - 86_400_000) });
  const list = await mail("Offers", { unsubscribeUrl: "https://x.example", automated: true });
  await agree({ hand: "turn" });
  await handOut(db);
  expect(await holder(old)).toBeNull();
  await expect(as("ben").team.handOutNow({ mailboxId: "box" })).rejects.toThrow("no longer");
  expect(await handOutNow(db, "box")).toBe(1);
  expect(await holder(old)).toBe("ana");
  expect(await holder(list)).toBeNull();
});

it("reminds the one who has it, then everyone, once each", async () => {
  await agree({ lateHours: 4, everyoneHours: 4, countWeekends: true });
  const id = await mail("Late", { sentAt: new Date(Date.now() - 5 * 3_600_000) });
  const lost = await mail("Lost", { sentAt: new Date(Date.now() - 5 * 3_600_000) });
  await as("ana").team.assign({ threadIds: [id], to: "ben" });
  told.mockClear();
  await remind(db);
  await remind(db);
  expect(news().sort()).toEqual([
    "ana: Waiting for more than 4 hours, and nobody has it",
    "ben: Waiting for more than 4 hours",
    "ben: Waiting for more than 4 hours, and nobody has it",
    "cleo: Waiting for more than 4 hours, and nobody has it",
  ]);
  told.mockClear();
  await remind(db, new Date(Date.now() + 4 * 3_600_000));
  await remind(db, new Date(Date.now() + 5 * 3_600_000));
  expect(news()).toEqual([
    "ana: Still waiting, Ben Okoro has it",
    "ben: Still waiting, Ben Okoro has it",
    "cleo: Still waiting, Ben Okoro has it",
  ]);
  const late = await as("cleo").team.list({ tab: "late" });
  expect(late.threads.map((t) => t.id).sort()).toEqual([id, lost].sort());
  expect((await as("cleo").team.numbers()).tabs.late).toBe(2);
});

it("does not count the weekend as waiting, unless told to", () => {
  // A Monday morning in Berlin.
  const monday = new Date("2027-01-04T09:00:00+01:00");
  const since = (hours: number, weekends = false) =>
    waitedSince(monday, hours, weekends, "Europe/Berlin").toISOString();
  expect(since(9)).toBe("2027-01-03T23:00:00.000Z");
  expect(since(10)).toBe("2027-01-01T22:00:00.000Z");
  expect(since(10, true)).toBe("2027-01-03T22:00:00.000Z");
});

it("lets the AI help only where someone may answer", async () => {
  const id = await mail();
  const model = (answers: unknown[]) => {
    chat.model = fakeModel(answers).model;
  };
  model([{ text: "star", fromAddress: null, action: { starred: true } }]);
  await expect(as("dan").prepareAgain({ id })).rejects.toThrow("no longer exists");
  await as("ben").prepareAgain({ id });
  await expect(
    as("dan").composeWithAi({ instruction: "Write to Maya", mailboxId: "box" }),
  ).rejects.toThrow("no longer exists");
});

it("lets a member's agent work with shared mail, but never beyond what they may do", async () => {
  const id = await mail();
  const run = async (who: Who, steps: Parameters<typeof fakeAgent>[0]) => {
    const { model, asked } = fakeAgent(steps);
    await db.insert(feature).values({ userId: who, name: "team", on: true }).onConflictDoNothing();
    const task = await startTask(db, who, { text: "Do it" });
    await as(who).updatePreferences({ agentAsks: "never" });
    await workNext(db, { model, web: { search: null, read: async () => ({}) as never } });
    const calls = await db.select().from(agentCall).where(eq(agentCall.taskId, task.id));
    return { asked: asked.join("\n"), calls };
  };
  const short = id.slice(0, 8);
  const reply = { emails: [{ reply_to: short, text: "Hello Maya" }] };
  const reader = await run("dan", [
    { tool: "read_mail", input: { ids: [short] } },
    { tool: "file_mail", input: { ids: [short], change: "done" } },
    { tool: "trash_mail", input: { ids: [short] } },
    { tool: "write_drafts", input: reply },
    { tool: "assign_conversation", input: { ids: [short], to: "me" } },
  ]);
  expect(reader.asked).toContain("Can you refund me?");
  expect(reader.calls.map((c) => c.state)).toEqual([
    "done",
    "failed",
    "failed",
    "failed",
    "failed",
  ]);
  expect(reader.calls[3]?.output).toContain("can only read");
  expect(await threadNow(id)).toMatchObject({ status: "inbox" });
  expect(await db.select().from(outgoing)).toEqual([]);

  const helper = await run("ben", [
    { tool: "list_team_mail", input: { show: "nobody" } },
    { tool: "assign_conversation", input: { ids: [short], to: "Cleo" } },
    { tool: "note_on_conversation", input: { id: short, text: "@Cleo please" } },
    { tool: "write_drafts", input: reply },
  ]);
  expect(helper.calls.map((c) => c.state)).toEqual(["done", "done", "done", "done"]);
  expect(await holder(id)).toBe("cleo");
  const [draft] = await db.select().from(outgoing);
  expect(draft).toMatchObject({ userId: "ben", mailboxId: "box", status: "draft" });
  // The task itself, and what was drafted, stay private to the one who gave it.
  expect((await as("cleo").agent()).tasks).toEqual([]);
  expect(await as("cleo").outgoing()).toEqual([]);
  expect((await as("cleo").thread({ id })).draft).toBeNull();
});

it("goes on as usual for a mailbox that is not shared", async () => {
  await db.insert(mailbox).values({
    id: "alone",
    userId: "ana",
    provider: "sample",
    name: "Ana",
    address: "ana@s.example",
  });
  const id = await receiveMail(db, "alone", { subject: "Hi", from: maya, to, html: "<p>Ok?</p>" });
  await as("ana").answer({ threadId: id, text: "Ok" });
  await post();
  expect(await as("ana").team.conversation({ threadId: id })).toBeNull();
  expect(await db.select().from(teamEvent)).toEqual([]);
  expect(await db.select().from(teamCase)).toEqual([]);
  const [sent] = await db
    .select()
    .from(message)
    .where(and(eq(message.threadId, id), eq(message.outgoing, true)));
  expect(sent?.from.name).toBe("Ana");
});
