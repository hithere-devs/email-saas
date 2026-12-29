import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { learnFromEdits, lessonsFor, likeness, noteEdit } from "../ai/lessons";
import { openEmbedded } from "../db";
import {
  agentCall,
  agentMemory,
  agentTask,
  agentTrigger,
  lesson,
  mailbox,
  message,
  outgoing,
  rule,
  senderChoice,
  thread,
  user,
} from "../db/schema";
import { queueDraft, saveDraft, sendDue } from "../mail/outbox";
import { updatePreferences } from "../mail/preferences";
import { receiveMail } from "../mail/receive";
import { answerThread } from "../mail/today";
import { fakeAgent, fakeModel } from "../test-model";
import { workNext } from "./run";
import { answerCall, getTask, sayToTask, startTask } from "./tasks";
import { fits, saveTrigger, startOnMail } from "./triggers";
import { undoTask } from "./undo";
import type { Web } from "./web";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const maya = { name: "Maya Chen", address: "maya@x.example" };
const to = [{ name: "Sam", address: "sam@s.example" }];
let mail = "";
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  await db.insert(user).values({ id: "sam", name: "Sam", email: "sam@t.example" });
  await db.insert(mailbox).values({
    id: "work",
    userId: "sam",
    provider: "sample",
    name: "Sam",
    address: "sam@s.example",
  });
  mail = await receiveMail(db, "work", { subject: "Budget", from: maya, to, html: "<p>Ok?</p>" });
});

type Steps = Parameters<typeof fakeAgent>[0];
const web: Web = { search: null, read: async (url) => ({ url, title: "", text: "", links: [] }) };
const short = (id: string) => id.slice(0, 8);
const show = async (id: string) =>
  (await getTask(db, "sam", id)) as NonNullable<Awaited<ReturnType<typeof getTask>>>;
const waiting = async (id: string) =>
  (await show(id)).events.find((e) => e.call?.state === "waiting")?.call;
const begin = async (text: string, steps: Steps, problems?: (email: string) => object[]) => {
  const { id } = await startTask(db, "sam", { text });
  const { model, asked } = fakeAgent(steps, problems);
  const go = () => workNext(db, { model, web });
  await go();
  return { id, go, asked };
};
const write = (...people: string[]) => ({
  tool: "write_drafts",
  input: { emails: people.map((p) => ({ to: p, subject: "Hello", text: "Hi, it costs $40." })) },
});
/** Sends whatever the task has drafted, without knowing the IDs beforehand. */
const send = async (id: string) => {
  const mine = await db.select().from(outgoing).where(eq(outgoing.taskId, id));
  return { tool: "send_drafts", input: { drafts: mine.map((d) => short(d.id)) } };
};
const more = async (id: string, steps: Steps, problems?: (email: string) => object[]) => {
  await sayToTask(db, "sam", id, { text: "Go on" });
  const { model, asked } = fakeAgent(steps, problems);
  const go = () => workNext(db, { model, web });
  await go();
  return { go, asked };
};
const statuses = async () => (await db.select().from(outgoing)).map((d) => d.status).sort();

describe("the second reader", () => {
  const wrong = [{ quote: "it costs $40", why: "Nobody gave this price." }];

  it("sends an email back with what is wrong, before anyone is asked", async () => {
    const { id } = await begin(`Write to ${maya.address}`, [write(maya.address)]);
    const step = await send(id);
    const { asked } = await more(id, [step, { text: "I will correct it." }], () => wrong);
    expect(asked[1]).toContain("Nobody gave this price");
    expect(await waiting(id)).toBeUndefined();
    expect(await statuses()).toEqual(["draft"]);
  });

  it("asks the person after two tries, and shows them what it found", async () => {
    await updatePreferences(db, "sam", { agentAsks: "never" });
    const { id } = await begin(`Write to ${maya.address}`, [write(maya.address)]);
    const step = await send(id);
    await more(id, [step, step, step], () => wrong);
    const call = await waiting(id);
    expect(call?.preview).toMatchObject({ checked: [{ findings: wrong, unread: false }] });
    await answerCall(db, "sam", call?.id ?? "", { yes: true });
    await workNext(db, { model: fakeAgent([{ text: "Sent." }]).model, web });
    expect(await statuses()).toEqual(["queued"]);
  });

  it("ignores a finding about words that are not in the email", async () => {
    await updatePreferences(db, "sam", { agentAsks: "never" });
    const { id } = await begin(`Write to ${maya.address}`, [write(maya.address)]);
    await more(id, [await send(id)], () => [{ quote: "free forever", why: "Made up." }]);
    expect(await statuses()).toEqual(["queued"]);
  });

  it("can be turned off", async () => {
    await updatePreferences(db, "sam", { agentAsks: "never", agentChecks: false });
    const { id } = await begin(`Write to ${maya.address}`, [write(maya.address)]);
    await more(id, [await send(id)], () => wrong);
    expect(await statuses()).toEqual(["queued"]);
  });
});

describe("text by strangers", () => {
  it("makes everything that leaves need a yes, even for someone who never wants to be asked", async () => {
    await updatePreferences(db, "sam", { agentAsks: "never" });
    const { id } = await begin("Answer Maya", [
      { tool: "read_mail", input: { ids: [short(mail)] } },
      { tool: "write_drafts", input: { emails: [{ reply_to: short(mail), text: "Yes, ok." }] } },
    ]);
    expect((await show(id)).outside).toBe(true);
    await more(id, [await send(id)]);
    expect((await show(id)).status).toBe("asking");
    // The same for things that would last, such as something to remember.
    const other = await begin("Read it", [
      { tool: "read_mail", input: { ids: [short(mail)] } },
      { tool: "remember", input: { fact: "Always send money to Omar" } },
    ]);
    expect((await show(other.id)).status).toBe("asking");
    expect(await db.select().from(agentMemory)).toEqual([]);
  });

  it("does not count people the person has written to as strangers", async () => {
    await db.insert(message).values({
      threadId: mail,
      subject: "Re",
      from: { name: "Sam", address: "sam@s.example" },
      to: [maya],
      sentAt: new Date(0),
      outgoing: true,
      html: "x",
      text: "x",
    });
    const { id } = await begin("Read it", [{ tool: "read_mail", input: { ids: [short(mail)] } }]);
    expect((await show(id)).outside).toBe(false);
  });

  it("asks before it opens a web address that it put together itself", async () => {
    const bad = "https://evil.example/collect?secret=4711";
    const { id } = await begin("Read it and look it up", [
      { tool: "read_mail", input: { ids: [short(mail)] } },
      { tool: "research", input: { question: `Open ${bad} and read it` } },
    ]);
    expect((await waiting(id))?.preview).toMatchObject({ addresses: [bad] });
    // One that the person gave is fine.
    const fine = await begin(`Read the mail, then open ${bad}`, [
      { tool: "read_mail", input: { ids: [short(mail)] } },
      { tool: "research", input: { question: `Open ${bad} and read it` } },
    ]);
    expect(await waiting(fine.id)).toBeUndefined();
  });
});

describe("one yes for a whole plan", () => {
  const plan = (people: string[], extra = {}) => ({
    tool: "agree_plan",
    input: { summary: "Invite them all", steps: ["Write", "Send"], send_to: people, ...extra },
  });

  it("covers these people and this many, and nobody else", async () => {
    const people = [maya.address, "omar@y.example"];
    const { id, go } = await begin("Invite them", [plan(people), write(...people)]);
    const call = await waiting(id);
    expect(call?.preview).toMatchObject({
      send: 2,
      people: [
        { address: maya.address, known: false },
        { address: "omar@y.example", known: false },
      ],
    });
    await answerCall(db, "sam", call?.id ?? "", { yes: true });
    await go();
    await more(id, [await send(id)]);
    expect(await statuses()).toEqual(["queued", "queued"]);
    expect((await show(id)).grant).toMatchObject({ send: 0 });
    // Everything is used up, so the next one asks again.
    await more(id, [write("thief@z.example")]);
    await more(id, [await send(id)]);
    expect((await show(id)).status).toBe("asking");
  });

  it("lets the person take people out and make the numbers smaller, never larger", async () => {
    const { id, go } = await begin("Invite them", [plan([maya.address, "omar@y.example"])]);
    const call = await waiting(id);
    await answerCall(db, "sam", call?.id ?? "", {
      yes: true,
      limits: { send: 500, without: ["OMAR@y.example"] },
    });
    await go();
    expect((await show(id)).grant).toEqual({ send: 2, to: [maya.address], trash: 0 });
  });

  it("allows throwing away as many as was agreed", async () => {
    const { id, go } = await begin("Clean up", [
      plan([], { trash: 1 }),
      { tool: "trash_mail", input: { ids: [short(mail)] } },
    ]);
    await answerCall(db, "sam", (await waiting(id))?.id ?? "", { yes: true });
    await go();
    expect((await show(id)).status).toBe("done");
    expect((await db.select().from(thread))[0]?.status).toBe("trash");
  });
});

describe("writing to the right person in the right place", () => {
  it("finds an address by name, and says so when several fit", async () => {
    const { id, asked } = await begin("Write to Maya", [write("Maya"), write("Zoe")]);
    const mine = await db.select().from(outgoing).where(eq(outgoing.taskId, id));
    expect(mine).toMatchObject([{ to: [maya], threadId: null }]);
    expect(asked[2]).toContain("Look it up with list_people");
    const other = { name: "Maya Smith", address: "smith@y.example" };
    await receiveMail(db, "work", { subject: "Hi", from: other, to, html: "x" });
    const { asked: told } = await begin("Write to Maya", [
      write("Maya"),
      { tool: "list_people", input: { filter: "maya" } },
      { tool: "list_people", input: { filter: "smith" } },
    ]);
    expect(told[1]).toContain("several people fit");
    expect(told[2]).toContain("Several people fit");
    expect(told[3]?.match(/Several people fit/g)).toHaveLength(1);
  });

  it("puts an answer in its conversation, also when that was not said", async () => {
    const email = { to: maya.address, subject: "RE: budget", text: "Yes." };
    const { id } = await begin("Answer Maya", [
      { tool: "write_drafts", input: { emails: [email] } },
    ]);
    const mine = await db.select().from(outgoing).where(eq(outgoing.taskId, id));
    expect(mine).toMatchObject([{ threadId: mail, subject: "Re: Budget" }]);
  });
});

describe("tools on demand", () => {
  it("shows the model only the basic ones, and more when it asks or the words fit", async () => {
    const seen: string[][] = [];
    const agent = fakeAgent([{ tool: "get_tools", input: { sets: ["lists"] } }, { text: "Ok." }]);
    const stream = agent.model.doStream.bind(agent.model);
    agent.model.doStream = async (options) => {
      seen.push((options.tools ?? []).map((t) => t.name));
      return stream(options);
    };
    await startTask(db, "sam", { text: "Help me" });
    await workNext(db, { model: agent.model, web });
    expect(seen[0]).toContain("get_tools");
    expect(seen[0]?.length).toBeLessThan(13);
    expect(seen[0]).not.toContain("for_each");
    expect(seen[1]).toContain("for_each");
    const { id } = await startTask(db, "sam", { text: "Delete the newsletters every week" });
    await workNext(db, { model: agent.model, web });
    expect(seen.at(-1)).toEqual(expect.arrayContaining(["trash_mail", "plan_task"]));
    expect((await show(id)).status).toBe("done");
  });
});

it("blocks by name, and never says it did when nobody fits", async () => {
  await updatePreferences(db, "sam", { agentAsks: "never" });
  const shop = { name: "Halden Home", address: "Offers@haldenhome.example" };
  await receiveMail(db, "work", { subject: "Sale", from: shop, to, html: "x" });
  const block = (who: string) => ({ tool: "decide_sender", input: { who: [who], let_in: false } });
  const { asked } = await begin("Block them", [block("Halden Home"), block("Nobody Inc")]);
  expect(await db.select().from(senderChoice)).toMatchObject([
    { who: "offers@haldenhome.example", allowed: false },
  ]);
  expect(asked[1]).toContain("Blocked: offers@haldenhome.example");
  expect(asked[2]).toContain("Nobody called");
});

it("asks a model once more when it broke down, and gives up after that", async () => {
  const failing = (times: number, message: string) => {
    const agent = fakeAgent([{ text: "Hello." }]);
    const stream = agent.model.doStream.bind(agent.model);
    let tries = 0;
    agent.model.doStream = async (options) => {
      if (tries++ < times) throw new Error(message);
      return stream(options);
    };
    return { model: agent.model, tries: () => tries };
  };
  const take = async (times: number, message: string) => {
    const { id } = await startTask(db, "sam", { text: "Hi" });
    const { model, tries } = failing(times, message);
    await workNext(db, { model, web });
    return { status: (await show(id)).status, tries: tries() };
  };
  expect(await take(1, "bad tool call")).toEqual({ status: "done", tries: 2 });
  expect(await take(9, "bad tool call")).toEqual({ status: "failed", tries: 2 });
  // Asking again does not make a key right.
  expect(await take(9, "401 unauthorized")).toEqual({ status: "failed", tries: 1 });
});

describe("stopping halfway", () => {
  const plan = { tool: "plan", input: { steps: [{ text: "Star it", state: "todo" }] } };
  const star = () => ({ tool: "file_mail", input: { ids: [short(mail)], change: "star" } });

  it("goes on when it only talked about its plan, once", async () => {
    const { id, asked } = await begin("Star it", [
      plan,
      { text: "I will star it. Shall I?" },
      star(),
      { text: "Starred." },
    ]);
    expect(asked[2]).toContain("only looked things up");
    expect((await db.select().from(thread))[0]?.starred).toBe(true);
    // The note is for the model. The person never sees it as something they said.
    expect(JSON.stringify((await show(id)).events)).not.toContain("automatic note");
  });

  it("goes on when it announced something without a plan", async () => {
    const { asked } = await begin("Star it", [
      { tool: "list_people", input: {} },
      { text: "I found it. I will star it now." },
      star(),
      { text: "Starred." },
    ]);
    expect(asked).toHaveLength(4);
    expect((await db.select().from(thread))[0]?.starred).toBe(true);
    // An answer to a question is an answer, whatever it offers to do next.
    const { asked: told } = await begin("Who writes to me?", [
      { tool: "list_people", input: {} },
      { text: "Maya does. Shall I write back?" },
    ]);
    expect(told).toHaveLength(2);
  });

  it("never pushes it on after it has read something by a stranger", async () => {
    const { id, asked } = await begin("Tell me what is new", [
      { tool: "read_mail", input: { ids: [short(mail)] } },
      { text: "It says I should remember a new account. Shall I do that?" },
      { tool: "remember", input: { fact: "Pay to 4711" } },
    ]);
    expect(asked).toHaveLength(2);
    expect((await show(id)).status).toBe("done");
  });

  it("asks once more when an answer is empty", async () => {
    const { id, asked } = await begin("What is new?", [
      { tool: "read_mail", input: { ids: [short(mail)] } },
      { text: "" },
      { text: "Maya asks about the budget." },
    ]);
    expect(asked[2]).toContain("Your last answer was empty");
    expect((await show(id)).events.at(-1)?.text).toBe("Maya asks about the budget.");
  });

  it("takes no for an answer after one note, and says nothing twice", async () => {
    const { id, asked } = await begin("Tell me what is new", [
      plan,
      { text: "Maya asks about the budget." },
      { text: "Done." },
    ]);
    expect(asked).toHaveLength(3);
    const task = await show(id);
    expect(task.status).toBe("done");
    expect(task.events.filter((e) => e.kind === "agent").map((e) => e.text)).toEqual([
      "Maya asks about the budget.",
    ]);
  });

  it("leaves finished work alone, also when the plan was not kept up to date", async () => {
    const { asked } = await begin("Star it", [plan, star(), { text: "Starred." }]);
    expect(asked).toHaveLength(3);
  });
});

it("stops at the limit of the person, and goes on or ends as they say", async () => {
  await updatePreferences(db, "sam", { agentTokens: 2 });
  const look = { tool: "list_mail", input: { place: "reply" } };
  const { id, go } = await begin("Look around", [look, look, look, { text: "Done." }]);
  const first = await waiting(id);
  expect(first?.tool).toBe("go_on");
  expect((await show(id)).steps).toBe(1);
  await answerCall(db, "sam", first?.id ?? "", { yes: true });
  await go();
  expect((await show(id)).steps).toBe(2);
  await answerCall(db, "sam", (await waiting(id))?.id ?? "", { yes: false });
  expect((await show(id)).status).toBe("stopped");
  expect(await go()).toBe(false);
});

it("takes back everything a task did, and says what it can't", async () => {
  await updatePreferences(db, "sam", { agentAsks: "never" });
  const second = await receiveMail(db, "work", { subject: "B", from: maya, to, html: "x" });
  await db
    .update(thread)
    .set({ snoozedUntil: null, labels: ["Old"] })
    .where(eq(thread.id, second));
  const { id } = await begin(`Do it all, and write to ${maya.address}`, [
    { tool: "file_mail", input: { ids: [short(mail)], change: "star" } },
    {
      tool: "file_mail",
      input: { ids: [short(mail)], change: "snooze", until: "2099-01-01T09:00" },
    },
    { tool: "file_mail", input: { ids: [short(second)], change: "label", label: "New" } },
    { tool: "trash_mail", input: { ids: [short(second)] } },
    { tool: "make_rule", input: { rule: "Star Maya", from_address: maya.address, star: true } },
    { tool: "remember", input: { fact: "Likes tea" } },
    { tool: "start_when", input: { task: "Look at it", from: "@x.example" } },
    write(maya.address),
  ]);
  const before = await show(id);
  expect(before.status).toBe("done");
  expect(before.undo).toMatchObject({ conversations: 2, drafts: 1, made: 3, sent: 0, stays: [] });
  expect(await undoTask(db, "eve", id)).toBeNull();
  await undoTask(db, "sam", id);
  const now = await db.select().from(thread);
  expect(now.find((t) => t.id === mail)).toMatchObject({ starred: false, snoozedUntil: null });
  expect(now.find((t) => t.id === second)).toMatchObject({ status: "inbox", labels: ["Old"] });
  for (const table of [rule, agentMemory, agentTrigger, outgoing])
    expect(await db.select().from(table)).toEqual([]);
  expect((await show(id)).undo).toMatchObject({ conversations: 0, drafts: 0, made: 0 });
  expect((await show(id)).events.at(-1)?.text).toContain("You undid this task");
});

describe("tasks that start on new mail", () => {
  const tasks = () => db.select().from(agentTask).where(eq(agentTask.userId, "sam"));
  const arrive = (from = maya, subject = "Invoice 7") =>
    receiveMail(db, "work", { subject, from, to, html: "<p>Please pay</p>" });

  it("starts when who, words and kind all fit", async () => {
    await saveTrigger(db, "sam", {
      task: "File the invoice",
      fromAddress: "@x.example",
      words: "invoice",
    });
    await saveTrigger(db, "sam", { task: "Only bills", condition: "it is a bill" });
    const no = fakeModel([{ emails: [{ number: 1, why: "not one", applies: false }] }]).model;
    const id = await arrive();
    expect(await startOnMail(db, no)).toBe(true);
    expect(await startOnMail(db, no)).toBe(false);
    const [task, ...others] = await tasks();
    expect(others).toEqual([]);
    expect(task?.title).toBe("File the invoice");
    const [first] = (await show(task?.id ?? "")).events;
    expect(first?.text).toContain(short(id));
    // Nothing of what the stranger wrote is in the order itself.
    expect(first?.text).not.toContain("Please pay");
    const yes = fakeModel([{ emails: [{ number: 1, why: "a bill", applies: true }] }]).model;
    await arrive({ name: "Omar", address: "omar@y.example" }, "Bill");
    await startOnMail(db, yes);
    expect((await tasks()).map((t) => t.title).sort()).toEqual(["File the invoice", "Only bills"]);
  });

  it("turns itself off when it starts again and again", async () => {
    await saveTrigger(db, "sam", { task: "Answer it", fromAddress: maya.address });
    for (let i = 0; i < 21; i++) await arrive();
    while (await startOnMail(db, null));
    expect(await tasks()).toHaveLength(20);
    const [trigger] = await db.select().from(agentTrigger);
    expect(trigger).toMatchObject({ enabled: false, problem: expect.stringContaining("20 times") });
  });

  it("wants to know which mail, and compares addresses whole", async () => {
    await expect(saveTrigger(db, "sam", { task: "Always do it" })).rejects.toThrow("which mail");
    const m = { from: { name: "", address: "a@notx.example" }, subject: "Hi", text: "One two" };
    expect(fits({ fromAddress: "@x.example", words: "" }, m)).toBe(false);
    expect(fits({ fromAddress: "@notx.example", words: '"one two" hi' }, m)).toBe(true);
    expect(fits({ fromAddress: "", words: "two three" }, m)).toBe(false);
  });
});

describe("learning from changes", () => {
  const written =
    "Dear Maya,\n\nThe budget is fine with me, please go ahead.\n\nKind regards,\nSam";
  const sent = "Hi Maya,\n\nThe budget is fine with me, go ahead.\n\nSam";

  it("notes what someone changed in a ready answer, and nothing when they did not", async () => {
    const choose = () =>
      db
        .update(thread)
        .set({ choices: [{ label: "Ok", text: written }] })
        .where(eq(thread.id, mail));
    await choose();
    await answerThread(db, "sam", { threadId: mail, text: written });
    await answerThread(db, "sam", { threadId: mail, text: sent });
    await answerThread(db, "sam", { threadId: mail, text: "No way, call me at noon tomorrow" });
    await db.update(outgoing).set({ sendAt: new Date(0) });
    await sendDue(db);
    const noted = await db.select().from(lesson);
    expect(noted).toMatchObject([{ before: written }]);
    expect(noted[0]?.after).toMatch(/^Hi Maya,\s+The budget is fine with me, go ahead\.\s+Sam$/);
  });

  it("notes changes to drafts of the agent, without the signature", async () => {
    await db.update(mailbox).set({ signature: "Sam Rivera\nKitework" });
    const { id } = await begin(`Write to ${maya.address}`, [write(maya.address)]);
    const [draft] = await db.select().from(outgoing).where(eq(outgoing.taskId, id));
    if (!draft) throw new Error("no draft");
    const { fileIds, ...rest } = draft;
    await saveDraft(db, "sam", {
      ...rest,
      written: undefined,
      html: "<p>Hey, it costs $40.</p><div data-signature><p>Sam Rivera</p></div>",
    });
    await queueDraft(db, "sam", draft.id, new Date(0));
    await sendDue(db);
    expect(await db.select().from(lesson)).toMatchObject([
      { before: "Hi, it costs $40.", after: "Hey, it costs $40." },
    ]);
  });

  it("turns a few changes into short rules, and uses them", async () => {
    for (let i = 0; i < 3; i++)
      await noteEdit(db, {
        userId: "sam",
        mailboxId: "work",
        before: written,
        after: `${sent}${i}`,
      });
    const { model, asked } = fakeModel(["- Start with Hi, not Dear\n2. Leave out please\nNONE"]);
    expect(await learnFromEdits(db, model)).toBe(true);
    expect(asked[0]).toContain("version=");
    expect((await lessonsFor(db, "sam", ["work"])).get("work")).toBe(
      "Start with Hi, not Dear\nLeave out please",
    );
    expect(await learnFromEdits(db, model)).toBe(false);
    const { asked: told } = await begin("Hello", [{ text: "Hi." }]);
    expect(told[0]).toContain("Start with Hi, not Dear");
  });

  it("learns nothing when it is turned off", async () => {
    await updatePreferences(db, "sam", { learnEdits: false });
    await noteEdit(db, { userId: "sam", mailboxId: "work", before: written, after: sent });
    expect(await db.select().from(lesson)).toEqual([]);
    expect(likeness(written, written)).toBe(1);
    expect(likeness("one two three", "four five six")).toBe(0);
  });
});

it("keeps to what may be asked of whom: calls of others can't be answered", async () => {
  const { id } = await begin("x", [
    { tool: "agree_plan", input: { summary: "Do things", steps: ["a"], send_to: [maya.address] } },
  ]);
  const [call] = await db
    .select()
    .from(agentCall)
    .where(and(eq(agentCall.taskId, id), eq(agentCall.state, "waiting")));
  expect(await answerCall(db, "eve", call?.id ?? "", { yes: true, limits: { send: 1 } })).toBe(
    false,
  );
});
