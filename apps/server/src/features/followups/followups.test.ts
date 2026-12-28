import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { workNext } from "../../agent/run";
import { answerCall, getTask, startTask } from "../../agent/tasks";
import { nudgeNext } from "../../ai/autopilot";
import { type Db, openEmbedded } from "../../db";
import {
  type FollowUpStep,
  followUp,
  followUpMail,
  mailbox,
  message,
  outgoing,
  thread,
  tracking,
  user,
} from "../../db/schema";
import { FakeGmail } from "../../gmail/fake";
import { pullChanges } from "../../gmail/sync";
import { cancelQueued, queueDraft, saveDraft, sendDue } from "../../mail/outbox";
import { updatePreferences } from "../../mail/preferences";
import { gmailProvider, type OutgoingMail } from "../../mail/providers";
import { receiveMail } from "../../mail/receive";
import { fakeAgent, fakeModel } from "../../test-model";
import { addNever } from "../health/never";
import { updateFeature } from "../settings";
import { listRuns, planNumbers, runOf } from "./list";
import { choosePlan, deletePlan, listPlans, savePlan } from "./plans";
import { findRun, nextMoment, skipStep, startRun } from "./runs";
import { chooseFor, isLeftOut } from "./start";
import { applies, approve, catchUp, followUpNext } from "./work";
import { fillIn } from "./write";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const DAY = 86_400_000;
const maya = { name: "Maya Chen", address: "maya@x.example" };
const sam = { name: "Sam", address: "sam@s.example" };
let left: OutgoingMail[] = [];
const provider = () => ({
  send: async (mail: OutgoingMail) => {
    left.push(mail);
  },
});
/** The tests move the clock of the plans ahead, but mail leaves by the real one. */
const go = async (refresh = async () => {}) => {
  await db.update(outgoing).set({ sendAt: new Date() }).where(eq(outgoing.status, "queued"));
  return sendDue(db, provider, refresh);
};
const days = (n: number) => new Date(Date.now() + n * DAY);
const open = { weekdays: [1, 2, 3, 4, 5, 6, 7], fromHour: 0, toHour: 24 };
const turn = (settings = {}, on = true) =>
  updateFeature(db, "sam", "followups", { on, settings: { ...open, ...settings } });

const step = (n: number, rest: Partial<FollowUpStep> = {}): FollowUpStep => ({
  days: n,
  when: "unanswered",
  write: "fixed",
  text: "Hi {first name}, any news about {subject}?",
  subject: "",
  ...rest,
});
const plan = async (...steps: FollowUpStep[]) =>
  (await savePlan(db, "sam", { name: "Test", steps })) as NonNullable<
    Awaited<ReturnType<typeof savePlan>>
  >;
/** Sends one email the way the app does, and gives back its conversation. */
async function send(choice?: Parameters<typeof chooseFor>[3], extra = {}) {
  const id = crypto.randomUUID();
  await saveDraft(db, "sam", {
    id,
    mailboxId: "work",
    to: [maya],
    cc: [],
    bcc: [],
    subject: "The budget",
    html: "<p>Can you send me the numbers?</p>",
    track: false,
    ...extra,
  });
  if (choice) await chooseFor(db, "sam", id, choice);
  await queueDraft(db, "sam", id);
  await go();
  const [row] = await db.select().from(outgoing).where(eq(outgoing.id, id));
  return row?.threadId as string;
}
const answer = (threadId?: string, extra = {}) =>
  receiveMail(db, "work", {
    threadId,
    subject: "Re: The budget",
    from: maya,
    to: [sam],
    html: "<p>Here you go.</p>",
    sentAt: new Date(Date.now() + 5000),
    ...extra,
  });
const only = async (threadId: string) =>
  (await db.select().from(followUp).where(eq(followUp.threadId, threadId)))[0] as NonNullable<
    Awaited<ReturnType<typeof findRun>>
  >;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  left = [];
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  const box = { provider: "sample" as const, name: "Sam", label: "Work" };
  await db.insert(mailbox).values([
    { ...box, id: "work", userId: "sam", address: sam.address },
    { ...box, id: "eves", userId: "eve", address: "eve@s.example" },
  ]);
  await updatePreferences(db, "sam", { undoSeconds: 0 });
});

describe("a plan", () => {
  it("starts with a few to choose from, and the last one can't be thrown away", async () => {
    const [first, ...rest] = await Promise.all([listPlans(db, "sam"), listPlans(db, "sam")]);
    expect(rest[0]).toHaveLength(first.length);
    expect(first.map((p) => p.name)).toContain("Gentle nudge");
    expect(await listPlans(db, "eve")).toHaveLength(first.length);
    for (const p of first.slice(1)) expect(await deletePlan(db, "sam", p.id)).toBe("gone");
    expect(await deletePlan(db, "sam", first[0]?.id ?? "")).toBe("last");
    expect(await deletePlan(db, "eve", first[0]?.id ?? "")).toBe("missing");
    expect(await choosePlan(db, "eve", null, first[0]?.id)).toBeNull();
  });
});

describe("starting", () => {
  it("does nothing while it is off, also for an email that had a choice", async () => {
    const p = await plan(step(3));
    await turn({ startFor: "all" }, false);
    await send({ planId: p.id });
    expect(await db.select().from(followUp)).toEqual([]);
    expect(await followUpNext(db, { now: days(10) })).toBe(false);
  });

  it("starts for a chosen email once it has left, and not for one without a choice", async () => {
    const p = await plan(step(3), step(5));
    await turn();
    const threadId = await send({ planId: p.id, mode: "send" });
    const run = await only(threadId);
    expect(run).toMatchObject({ mode: "send", state: "running", step: 0, automatic: false });
    expect(run.dueAt?.getTime()).toBeGreaterThan(days(2.9).getTime());
    await send();
    expect(await db.select().from(followUp)).toHaveLength(1);
  });

  it("starts by itself for the mail the person chose, and leaves out what they left out", async () => {
    await plan(step(3));
    const count = async () => (await db.select().from(followUp)).length;
    await turn({ startFor: "new" });
    await send();
    expect(await count()).toBe(1);
    await send();
    expect(await count(), "Maya is known by now").toBe(1);
    await turn({ startFor: "all" });
    await send();
    expect(await count()).toBe(2);
    await send(undefined, { html: "<p>Thank you, all good.</p>" });
    expect(await count(), "asks for nothing").toBe(2);
    await send({ planId: null });
    expect(await count(), "none for this one").toBe(2);
    await turn({ leaveOut: ["x.example"] });
    await send();
    expect(await count()).toBe(2);
    await turn({ leaveOut: [], startMailboxes: ["other"] });
    await send();
    expect(await count()).toBe(2);
  });

  it("does not start when they have answered or nothing was sent", async () => {
    const p = await plan(step(3));
    await turn();
    const threadId = await send();
    await expect(startRun(db, "eve", { threadId, plan: p })).rejects.toThrow("no longer exists");
    await answer(threadId);
    await expect(startRun(db, "sam", { threadId, plan: p })).rejects.toThrow("already answered");
    const theirs = await answer();
    await expect(startRun(db, "sam", { threadId: theirs, plan: p })).rejects.toThrow("not written");
  });
});

describe("a step that is due", () => {
  it("asks first, sends the person's words, and plans the next one", async () => {
    const p = await plan(step(3), step(5));
    await turn();
    const threadId = await send({ planId: p.id });
    expect(await followUpNext(db, { now: days(2) })).toBe(false);
    expect(await followUpNext(db, { now: days(3.01) })).toBe(true);
    const { waiting } = await listRuns(db, "sam");
    expect(waiting[0]?.mail).toMatchObject({
      subject: "Re: The budget",
      text: "Hi Maya, any news about The budget?",
    });
    expect((await listRuns(db, "eve")).waiting).toEqual([]);
    expect(left).toHaveLength(1);
    const run = await only(threadId);
    expect(await approve(db, run, { text: "Hello again" })).toMatchObject({ state: "sent" });
    expect(await approve(db, run), "a second press does nothing").toMatchObject({ state: "gone" });
    await go();
    expect(left[1]).toMatchObject({ to: [maya], text: "Hello again", subject: "Re: The budget" });
    const after = await only(threadId);
    expect(after).toMatchObject({ state: "running", step: 1, sent: 1 });
    expect(after.dueAt?.getTime()).toBeGreaterThan(days(4.9).getTime());
    expect(await db.select().from(message).where(eq(message.threadId, threadId))).toHaveLength(2);
  });

  it("goes out by itself when that was chosen, once, also after a restart", async () => {
    const p = await plan(step(1), step(1));
    await turn({ mode: "send" });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(1.01) });
    expect(await only(threadId)).toMatchObject({ state: "queued" });
    // As if the server had stopped before noting anything, and did it again.
    await db.update(followUp).set({ state: "running", claimedAt: null, dueAt: new Date() });
    await followUpNext(db);
    await go();
    await go();
    await catchUp(db);
    expect(left).toHaveLength(2);
    expect(await only(threadId)).toMatchObject({ step: 1, sent: 1, state: "running" });
  });

  it("notices an email that left although nothing was noted", async () => {
    const p = await plan(step(1), step(1));
    await turn({ mode: "send" });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(1.01) });
    await db.update(outgoing).set({ status: "sent" });
    await catchUp(db);
    expect(await only(threadId)).toMatchObject({ step: 1, sent: 1, state: "running" });
  });

  it("is put in Drafts, and goes on when the person sends or throws it away", async () => {
    const p = await plan(step(1), step(1), step(1));
    await turn({ mode: "draft" });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(1.01) });
    const [draft] = await db.select().from(outgoing).where(eq(outgoing.status, "draft"));
    expect(draft).toMatchObject({ threadId, subject: "Re: The budget" });
    await catchUp(db);
    expect(await only(threadId)).toMatchObject({ state: "drafted" });
    await queueDraft(db, "sam", draft?.id ?? "");
    await go();
    expect(await only(threadId)).toMatchObject({ state: "running", step: 1, sent: 1 });
    await followUpNext(db, { now: days(3) });
    await db.delete(outgoing).where(eq(outgoing.status, "draft"));
    await catchUp(db);
    expect(await only(threadId)).toMatchObject({ state: "running", step: 2, sent: 1 });
  });

  it("starts a new conversation for a new subject, and hears an answer there", async () => {
    const p = await plan(step(1, { subject: "Quick question about {subject}" }), step(1));
    await turn({ mode: "send", stopOnOtherMail: false });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(1.01) });
    await go();
    expect(left[1]).toMatchObject({ subject: "Quick question about The budget", reply: undefined });
    const run = await only(threadId);
    expect(run.threadIds).toHaveLength(2);
    await answer(run.threadIds[1]);
    await catchUp(db);
    expect(await only(threadId)).toMatchObject({ state: "finished", result: "answered", sent: 1 });
    expect(await runOf(db, "sam", run.threadIds[1] ?? "")).toMatchObject({ id: run.id });
  });

  it("is written by the AI, and waits for the person when the AI leaves a gap or fails", async () => {
    const p = await plan(
      step(1, { write: "ai", text: "" }),
      step(1, { write: "guided", text: "Be brief" }),
    );
    await turn({ mode: "send" });
    const threadId = await send({ planId: p.id });
    const good = fakeModel(["Hi Maya \u2014 did you get to the numbers?"]);
    await followUpNext(db, { model: good.model, now: days(1.01) });
    expect(good.asked[0]).toContain("Can you send me the numbers?");
    await go();
    expect(left[1]?.text).toBe("Hi Maya, did you get to the numbers?");
    const gap = fakeModel(["Hi Maya, can we talk on [day]?"]);
    await followUpNext(db, { model: gap.model, now: days(2.1) });
    expect(gap.asked[0]).toContain("Be brief");
    expect(await only(threadId)).toMatchObject({
      state: "asking",
      note: "There is a gap to fill in.",
    });

    const other = await send({ planId: p.id });
    const broken = fakeModel([
      () => {
        throw new Error("down");
      },
    ]);
    for (let i = 0; i < 3; i++) await followUpNext(db, { model: broken.model, now: days(3 + i) });
    expect(await only(other)).toMatchObject({ state: "asking" });
    expect((await only(other)).note).toContain("did not answer");
  });

  it("waits for the person when its day has long passed", async () => {
    const p = await plan(step(1));
    await turn({ mode: "send" });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(20) });
    expect(await only(threadId)).toMatchObject({ state: "asking" });
    expect(left).toHaveLength(1);
  });

  it("moves to the next day when enough went out by themselves", async () => {
    const p = await plan(step(1));
    await turn({ mode: "send", perDay: 1 });
    await send({ planId: p.id });
    await send({ planId: p.id }, { to: [{ name: "", address: "b@y.example" }] });
    // On the same day as the clock of the emails themselves.
    await db.update(followUp).set({ dueAt: new Date() });
    await followUpNext(db);
    await followUpNext(db);
    const runs = await db.select().from(followUp);
    expect(runs.map((r) => r.state).sort()).toEqual(["queued", "running"]);
    expect(runs.find((r) => r.state === "running")?.note).toContain("1 a day");
  });
});

describe("stopping", () => {
  const ready = async (mode: "ask" | "send" = "send", settings = {}) => {
    const p = await plan(step(1), step(1));
    await turn({ mode, ...settings });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(1.01) });
    return threadId;
  };

  it("stops at an answer that comes in a second before the follow-up leaves", async () => {
    const threadId = await ready();
    // It is only found when the mailbox is read right before sending.
    await go(async () => void (await answer(threadId)));
    expect(left).toHaveLength(1);
    expect(await only(threadId)).toMatchObject({ state: "finished", result: "answered", sent: 0 });
    expect(await db.select().from(outgoing).where(eq(outgoing.status, "sending"))).toEqual([]);
    expect((await planNumbers(db, "sam"))[0]).toMatchObject({ started: 1, answered: 1 });
  });

  it("finds an answer that is in Gmail but was not fetched yet", async () => {
    const gmail = new FakeGmail();
    await db
      .update(mailbox)
      .set({ provider: "gmail", address: "sam@gmail.example", historyId: gmail.historyId })
      .where(eq(mailbox.id, "work"));
    const byGmail = () => gmailProvider(gmail.client());
    const fetchLatest = (db: Db, box: typeof mailbox.$inferSelect) =>
      pullChanges(db, gmail.client(), box);
    const now = () =>
      db.update(outgoing).set({ sendAt: new Date() }).where(eq(outgoing.status, "queued"));
    const p = await plan(step(1), step(1));
    await turn({ mode: "send" });
    const id = crypto.randomUUID();
    const letter = { cc: [], bcc: [], subject: "The budget", html: "<p>Ready?</p>", track: false };
    await saveDraft(db, "sam", { id, mailboxId: "work", to: [maya], ...letter });
    await chooseFor(db, "sam", id, { planId: p.id });
    await queueDraft(db, "sam", id);
    await sendDue(db, byGmail, fetchLatest);
    const [run] = await db.select().from(followUp);
    await followUpNext(db, { now: days(1.01) });
    await now();
    await sendDue(db, byGmail, fetchLatest);
    expect(gmail.sent, "nobody answered, so it leaves").toHaveLength(2);
    expect(gmail.sent[1]?.threadId).toBe(gmail.messages.get("m101")?.threadId);

    await followUpNext(db, { now: days(2.5) });
    const reply = gmail.deliver({ threadId: gmail.messages.get("m101")?.threadId, text: "Yes!" });
    reply.internalDate = String(Date.now() + 2000);
    await now();
    await sendDue(db, byGmail, fetchLatest);
    expect(gmail.sent).toHaveLength(2);
    expect(await findRun(db, "sam", run?.id ?? "")).toMatchObject({ result: "answered", sent: 1 });
  });

  it("does not send when the mailbox can't be read, and tries again later", async () => {
    await ready();
    await go(async () => {
      throw new Error("offline");
    });
    expect(left).toHaveLength(1);
    const [row] = await db.select().from(outgoing).where(eq(outgoing.status, "queued"));
    expect(row?.sendAt?.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000);
  });

  it("refuses a yes after an answer", async () => {
    const threadId = await ready("ask");
    const run = await only(threadId);
    await answer(threadId);
    expect(await approve(db, run)).toMatchObject({ state: "finished" });
    expect(left).toHaveLength(1);
  });

  it("stops when they write in another conversation, unless that does not count", async () => {
    const p = await plan(step(1));
    await turn({ mode: "send" });
    const threadId = await send({ planId: p.id });
    await answer();
    await followUpNext(db, { now: days(1.01) });
    expect(await only(threadId)).toMatchObject({ result: "answered" });
    await turn({ stopOnOtherMail: false });
    const other = await send({ planId: p.id });
    await answer();
    await followUpNext(db, { now: days(1.01) });
    expect(await only(other)).toMatchObject({ state: "queued" });
  });

  it("stops at a failed delivery, a finished conversation, a click, and the trash", async () => {
    const p = await plan(step(1));
    const due = async (threadId: string) => {
      await followUpNext(db, { now: days(1.01) });
      return (await only(threadId)).result;
    };
    await turn({ mode: "send", stopOnClick: true });
    const failed = await send({ planId: p.id });
    await db.update(message).set({
      delivery: [{ address: maya.address, state: "failed", reason: "Gone", at: "2027-01-01" }],
    });
    await catchUp(db);
    expect((await only(failed)).result).toBe("failed");

    const done = await send({ planId: p.id });
    await db.update(thread).set({ status: "done" }).where(eq(thread.id, done));
    expect(await due(done)).toBe("done");
    const trashed = await send({ planId: p.id });
    await db.update(thread).set({ status: "trash" }).where(eq(thread.id, trashed));
    expect(await due(trashed)).toBe("stopped");
    const clicked = await send({ planId: p.id }, { track: true });
    await db.update(tracking).set({ lastClickedAt: new Date() });
    expect(await due(clicked)).toBe("clicked");
  });

  it("waits longer after an automatic reply, and writes the text again then", async () => {
    const p = await plan(step(1));
    await turn({ mode: "ask", pauseDays: 7 });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(1.01) });
    expect(await only(threadId)).toMatchObject({ state: "asking" });
    await answer(threadId, { automated: true });
    await catchUp(db);
    const run = await only(threadId);
    expect(run).toMatchObject({ state: "running", step: 0 });
    expect(run.dueAt?.getTime()).toBeGreaterThan(days(6.9).getTime());
    expect(await db.select().from(followUpMail)).toEqual([]);
    await catchUp(db);
    expect((await only(threadId)).dueAt).toEqual(run.dueAt);

    await turn({ autoReply: "answer" });
    const other = await send({ planId: p.id });
    await answer(other, { automated: true });
    await catchUp(db);
    expect(await only(other)).toMatchObject({ result: "answered" });
  });

  it("counts the days again when the person writes themselves", async () => {
    const p = await plan(step(2));
    await turn({ mode: "send" });
    const threadId = await send({ planId: p.id });
    await db.insert(message).values({
      threadId,
      subject: "Re: The budget",
      from: sam,
      to: [maya],
      sentAt: days(1),
      outgoing: true,
      html: "<p>One more thing</p>",
      text: "One more thing",
    });
    await followUpNext(db, { now: days(2.01) });
    const run = await only(threadId);
    expect(run.state).toBe("running");
    expect(run.dueAt?.getTime()).toBeGreaterThan(days(2.9).getTime());
  });

  it("goes back to the person when it was taken back or the feature is turned off", async () => {
    const threadId = await ready();
    const [row] = await db.select().from(outgoing).where(eq(outgoing.status, "queued"));
    await cancelQueued(db, "sam", row?.id ?? "");
    await catchUp(db);
    expect(await only(threadId)).toMatchObject({ state: "drafted" });

    const other = await ready();
    await turn({}, false);
    await go();
    expect(left.length, "only the two first emails").toBe(2);
    expect(await only(other)).toMatchObject({ state: "asking" });
  });

  it("ends some time after the last one, the way the person wants", async () => {
    const p = await plan(step(1));
    await turn({ mode: "send", waitAfterLast: 2, afterLast: "done" });
    const threadId = await send({ planId: p.id });
    await followUpNext(db, { now: days(1.01) });
    await go();
    expect(await only(threadId)).toMatchObject({ step: 1, sent: 1, state: "running" });
    await followUpNext(db, { now: days(2.5) });
    expect(await only(threadId)).toMatchObject({ result: "unanswered" });
    const [row] = await db.select().from(thread).where(eq(thread.id, threadId));
    expect(row?.status).toBe("done");
  });

  it("can leave one out", async () => {
    const p = await plan(step(1), step(4));
    await turn();
    const threadId = await send({ planId: p.id });
    expect(await skipStep(db, await only(threadId), "Not this one")).toBe(true);
    const run = await only(threadId);
    expect(run).toMatchObject({ step: 1, sent: 0, state: "running" });
    expect(run.dueAt?.getTime()).toBeGreaterThan(days(3.9).getTime());
  });
});

it("writes once for a plan with a step for opened and one for not opened mail", () => {
  const opened = { opened: true, clicked: false };
  const closed = { opened: false, clicked: false };
  const goes = (when: FollowUpStep["when"], reading: typeof opened | null) =>
    !applies({ when }, reading);
  for (const reading of [opened, closed, null])
    expect(Number(goes("unopened", reading)) + Number(goes("opened", reading))).toBe(1);
  expect(goes("unopened", null)).toBe(true);
  expect(goes("clicked", null)).toBe(false);
  expect(goes("unanswered", opened)).toBe(true);
});

it("leaves autopilot's nudge out while a plan is at work", async () => {
  const p = await plan(step(10));
  await turn();
  const threadId = await send({ planId: p.id });
  expect(await nudgeNext(db, null, { now: days(5) })).toBe(false);
  await turn({}, false);
  expect(await nudgeNext(db, null, { now: days(5) })).toBe(true);
  const [row] = await db.select().from(thread).where(eq(thread.id, threadId));
  expect(row?.choices).toHaveLength(1);
});

it("keeps to the hours and days", () => {
  const hours = { fromHour: 9, toHour: 17, weekdays: [1, 2, 3, 4, 5], timeZone: "Europe/Berlin" };
  const at = (text: string) => nextMoment(new Date(text), hours).toISOString();
  expect(at("2027-01-04T10:15:00Z")).toBe("2027-01-04T10:15:00.000Z");
  expect(at("2027-01-04T19:00:00Z")).toBe("2027-01-05T08:00:00.000Z");
  expect(at("2027-01-08T16:30:00Z"), "Friday evening to Monday").toBe("2027-01-11T08:00:00.000Z");
});

it("fills in names, and leaves words it does not know", () => {
  const me = { name: "Sam Rivera", address: "", style: "", about: "", timeZone: "UTC" };
  const facts = { subject: "Re: Fwd: Budget", me, firstSentAt: new Date("2027-01-04T10:00:00Z") };
  expect(
    fillIn("Hi {First Name}, {subject} from {date}. {my first name} {what}", {
      ...facts,
      to: maya,
    }),
  ).toBe("Hi Maya, Budget from 4 January. Sam {what}");
  expect(fillIn("Hi {first name}", { ...facts, to: { name: "", address: "a@b.example" } })).toBe(
    "Hi there",
  );
});

it("knows addresses and domains that are left out", () => {
  expect(isLeftOut("A@Sub.x.example", ["@x.example"])).toBe(true);
  expect(isLeftOut("a@notx.example", ["x.example"])).toBe(false);
  expect(isLeftOut("a@x.example", ["b@x.example"])).toBe(false);
});

describe("the agent", () => {
  const web = {
    search: null,
    read: async (url: string) => ({ url, title: "", text: "", links: [] }),
  };
  const work = (steps: Parameters<typeof fakeAgent>[0]) => {
    const agent = fakeAgent(steps);
    return workNext(db, { model: agent.model, web }).then(() => agent.asked);
  };
  const emails = ["a@y.example", "b@y.example"].map((to) => ({
    to,
    subject: "Hello",
    text: "Hi, ok?",
  }));

  it("follows up on what it wrote after a yes, and never sends to someone on the list", async () => {
    await turn({ mode: "send" });
    await updateFeature(db, "sam", "health", { on: true, settings: { gapSeconds: 0 } });
    await addNever(db, "sam", [{ address: "b@y.example", why: "person" }]);
    const { id } = await startTask(db, "sam", { text: "Write to both" });
    await work([{ tool: "write_drafts", input: { emails } }, { text: "Done." }]);
    const drafts = (await db.select().from(outgoing)).map((d) => d.id.slice(0, 8));
    const waits = async () =>
      (await getTask(db, "sam", id))?.events.find((e) => e.call?.state === "waiting")?.call;

    const { sayToTask } = await import("../../agent/tasks");
    await sayToTask(db, "sam", id, { text: "Follow up, then send" });
    await work([{ tool: "follow_up", input: { drafts, plan: "gentle" } }]);
    const asks = await waits();
    expect(asks).toMatchObject({ tool: "follow_up", preview: { plan: "Gentle nudge", emails: 2 } });
    expect(JSON.stringify(asks?.preview)).toContain("Each one is sent by itself.");
    await answerCall(db, "sam", asks?.id ?? "", { yes: true });
    await work([{ tool: "send_drafts", input: { drafts } }]);
    const sends = await waits();
    expect(sends?.preview).toMatchObject({ never: ["b@y.example"] });
    await answerCall(db, "sam", sends?.id ?? "", { yes: true });
    const asked = await work([{ text: "Sent." }]);
    expect(asked[0]).toContain("never write to list: b@y.example");
    await go();
    expect(left.map((m) => m.to[0]?.address)).toEqual(["a@y.example"]);
    expect(await db.select().from(followUp)).toMatchObject([
      { planName: "Gentle nudge", mode: "send", state: "running" },
    ]);
  });

  it("has none of these tools while the feature is off", async () => {
    await startTask(db, "sam", { text: "Stop all" });
    const asked = await work([{ tool: "stop_follow_ups", input: { all: true } }, { text: "Ok." }]);
    expect(asked[1]).toContain("unavailable tool 'stop_follow_ups'");
  });
});
