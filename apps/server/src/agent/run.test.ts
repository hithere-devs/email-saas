import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openEmbedded } from "../db";
import {
  agentCall,
  agentMemory,
  agentTask,
  agentTool,
  mailbox,
  message,
  outgoing,
  rule,
  thread,
  user,
} from "../db/schema";
import { saveFile } from "../mail/files";
import { saveDraft } from "../mail/outbox";
import { updatePreferences } from "../mail/preferences";
import { receiveMail } from "../mail/receive";
import { fakeAgent } from "../test-model";
import { spread, stopBouncing } from "./pace";
import { workNext } from "./run";
import { answerCall, getTable, getTask, sayToTask, startTask, stopTask } from "./tasks";
import type { Web } from "./web";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const maya = { name: "Maya Chen", address: "maya@x.example" };
let mail = "";
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  const box = { provider: "sample" as const, name: "Sam", label: "Work" };
  await db.insert(mailbox).values([
    { ...box, id: "work", userId: "sam", address: "sam@s.example" },
    { ...box, id: "eves", userId: "eve", address: "eve@s.example" },
  ]);
  const to = [{ name: "Sam", address: "sam@s.example" }];
  mail = await receiveMail(db, "work", { subject: "Budget", from: maya, to, html: "<p>Ok?</p>" });
});

type Steps = Parameters<typeof fakeAgent>[0];
/** The agent's own steps come from a script. Helpers get their answers from a function. */
const model = (steps: Steps, help: (prompt: string) => unknown = () => ({})) => {
  const agent = fakeAgent(steps);
  const both = new MockLanguageModelV4({
    doStream: agent.model.doStream,
    doGenerate: async (options) =>
      options.responseFormat?.type === "json"
        ? agent.model.doGenerate(options)
        : {
            content: [
              {
                type: "tool-call",
                toolCallId: "h",
                toolName: "finish",
                input: JSON.stringify(await help(JSON.stringify(options.prompt.at(-1)))),
              },
            ],
            finishReason: { unified: "tool-calls", raw: undefined },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
            warnings: [],
          },
  });
  return { model: both, asked: agent.asked };
};
const web: Web = { search: null, read: async (url) => ({ url, title: "", text: "", links: [] }) };
const show = async (id: string) =>
  (await getTask(db, "sam", id)) as NonNullable<Awaited<ReturnType<typeof getTask>>>;
const waitingCall = async (id: string) =>
  (await show(id)).events.find((e) => e.call?.state === "waiting")?.call;
const start = async (text: string, extra = {}) =>
  (await startTask(db, "sam", { text, ...extra })).id;
const short = (id: string) => id.slice(0, 8);
const draftStep = (to: string) => ({
  tool: "write_drafts",
  input: { emails: [{ to, subject: "Hello", text: "Hi, how are you?" }] },
});
const drafts = () => db.select().from(outgoing);

describe("a task", () => {
  it("uses tools, sees what they give, and answers", async () => {
    const id = await start("What does Maya want?");
    const { model: m, asked } = model([
      { tool: "search_mail", input: { query: "budget" } },
      { tool: "read_mail", input: { ids: [short(mail)] } },
      { text: `She asks if the budget is ok [mail:${short(mail)}].` },
    ]);
    expect(await workNext(db, { model: m, web })).toBe(true);
    expect(asked[1]).toContain(short(mail));
    expect(asked[2]).toContain("Ok?");
    const task = await show(id);
    expect(task).toMatchObject({ status: "done", steps: 3, title: "What does Maya want?" });
    expect(task.events.map((e) => e.call?.label ?? e.text)).toEqual([
      "What does Maya want?",
      "Searching mail for budget",
      "Reading 1 conversation",
      expect.stringContaining("She asks"),
    ]);
    expect(task.sources).toMatchObject([{ threadId: mail, subject: "Budget" }]);
    expect(await workNext(db, { model: m, web })).toBe(false);
    expect(await getTask(db, "eve", id)).toBeNull();
  });

  it("goes on with a new message, and knows what was said before", async () => {
    const id = await start("Hello");
    await workNext(db, { model: model([{ text: "Hi." }]).model, web });
    expect(await sayToTask(db, "eve", id, { text: "Mine" })).toBe(false);
    await sayToTask(db, "sam", id, { text: "And now?" });
    const { model: m, asked } = model([{ text: "Now this." }]);
    await workNext(db, { model: m, web });
    expect(asked[0]).toMatch(/Hello.*Hi\..*And now\?/s);
    expect((await show(id)).status).toBe("done");
  });

  it("tells the model when a tool or its input does not exist, and goes on", async () => {
    const id = await start("Do it");
    const { model: m, asked } = model([
      { tool: "fly", input: {} },
      { tool: "list_mail", input: { place: "moon" } },
      { tool: "read_mail", input: { ids: ["00000000"] } },
      { text: "I could not." },
    ]);
    await workNext(db, { model: m, web });
    expect(asked[1]).toMatch(/no tool called fly|unavailable tool/i);
    expect(asked[2]).toMatch(/does not fit|invalid/i);
    expect(asked[3]).toContain("no conversations with those IDs");
    expect((await show(id)).status).toBe("done");
  });

  it("says why it stopped when the model fails, and can go on later", async () => {
    const id = await start("Do it");
    const broken = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error("Cannot connect to API: ECONNREFUSED");
      },
    });
    await workNext(db, { model: broken, web });
    const stopped = await show(id);
    expect({ status: stopped.status, error: stopped.error }).toEqual({
      status: "failed",
      error: "The AI model could not be reached.",
    });
    await sayToTask(db, "sam", id, { text: "Try again" });
    await workNext(db, { model: model([{ text: "Done." }]).model, web });
    expect(await show(id)).toMatchObject({ status: "done", error: null });
  }, 20_000);

  it("changes only what is theirs, and what it changed can be undone", async () => {
    const other = await receiveMail(db, "eves", { subject: "x", from: maya, to: [], html: "x" });
    await start("Star it");
    const ids = [short(mail), short(other)];
    const { model: m, asked } = model([{ tool: "file_mail", input: { ids, change: "star" } }]);
    await workNext(db, { model: m, web });
    expect(asked[1]).toContain("1 IDs were not found");
    const rows = await db.select().from(thread);
    expect(rows.map((t) => [t.id === mail, t.starred]).sort()).toEqual([
      [false, false],
      [true, true],
    ]);
  });
});

describe("asking", () => {
  it("waits for a yes before it sends, and sends once", async () => {
    const id = await start(`Write to ${maya.address}`);
    const first = model([draftStep(maya.address)]);
    await workNext(db, { model: first.model, web });
    const [draft] = await drafts();
    expect(draft).toMatchObject({ status: "draft", to: [maya] });
    await sayToTask(db, "sam", id, { text: "Send it" });
    const { model: m, asked } = model([
      { tool: "send_drafts", input: { drafts: [short(draft?.id ?? "")] } },
      { text: "Sent." },
    ]);
    await workNext(db, { model: m, web });
    expect((await show(id)).status).toBe("asking");
    expect((await drafts())[0]?.status).toBe("draft");
    const call = await waitingCall(id);
    expect(call?.preview).toMatchObject({
      emails: [{ to: [maya], subject: "Hello", text: "Hi, how are you?" }],
      strangers: [],
    });
    // Nothing happens until there is an answer, and only from the right person.
    expect(await workNext(db, { model: m, web })).toBe(false);
    expect(await answerCall(db, "eve", call?.id ?? "", { yes: true })).toBe(false);
    expect(await answerCall(db, "sam", call?.id ?? "", { yes: true })).toBe(true);
    expect(await answerCall(db, "sam", call?.id ?? "", { yes: true })).toBe(false);
    await workNext(db, { model: m, web });
    expect(asked[1]).toContain("1 on their way");
    expect((await drafts())[0]).toMatchObject({ status: "queued", taskId: id });
    expect((await show(id)).status).toBe("done");
  });

  it("does not do it after a no, and passes on why", async () => {
    const id = await start("Delete it");
    const { model: m, asked } = model([{ tool: "trash_mail", input: { ids: [short(mail)] } }]);
    await workNext(db, { model: m, web });
    const call = await waitingCall(id);
    await answerCall(db, "sam", call?.id ?? "", { yes: false, note: "Only the old ones" });
    await workNext(db, { model: m, web });
    expect(asked[1]).toContain("Only the old ones");
    expect((await db.select().from(thread))[0]?.status).toBe("inbox");
  });

  it("takes a message instead of a yes as a no", async () => {
    const id = await start("Delete it");
    const { model: m, asked } = model([{ tool: "trash_mail", input: { ids: [short(mail)] } }]);
    await workNext(db, { model: m, web });
    await sayToTask(db, "sam", id, { text: "Wait, star it" });
    await workNext(db, { model: m, web });
    expect(asked[1]).toMatch(/Not approved.*Wait, star it/s);
    expect((await db.select().from(thread))[0]?.status).toBe("inbox");
  });

  it("follows the person's choice of when to ask", async () => {
    const star = { tool: "file_mail", input: { ids: [short(mail)], change: "star" } };
    await updatePreferences(db, "sam", { agentAsks: "always" });
    const careful = await start("Star it");
    await workNext(db, { model: model([star]).model, web });
    expect((await show(careful)).status).toBe("asking");

    await updatePreferences(db, "sam", { agentAsks: "never" });
    const free = await start("Delete it");
    const trash = { tool: "trash_mail", input: { ids: [short(mail)] } };
    await workNext(db, { model: model([trash]).model, web });
    expect((await show(free)).status).toBe("done");
    expect((await db.select().from(thread))[0]?.status).toBe("trash");
  });

  it("asks anyway when an address came from nowhere the person knows", async () => {
    await updatePreferences(db, "sam", { agentAsks: "never" });
    const send = async (to: string, text: string) => {
      const id = await start(text);
      await workNext(db, { model: model([draftStep(to)]).model, web });
      const draft = (await drafts()).find((d) => d.status === "draft" && d.to[0]?.address === to);
      await sayToTask(db, "sam", id, { text: "Go" });
      const step = { tool: "send_drafts", input: { drafts: [short(draft?.id ?? "")] } };
      await workNext(db, { model: model([step]).model, web });
      return id;
    };
    expect((await show(await send("omar@y.example", "Write to omar@y.example"))).status).toBe(
      "done",
    );
    const odd = await send("thief@z.example", "Write to Omar");
    expect((await show(odd)).status).toBe("asking");
    expect((await waitingCall(odd))?.preview).toMatchObject({ strangers: ["thief@z.example"] });
  });

  it("can ask a question and use the answer", async () => {
    const id = await start("Plan lunch");
    const question = { question: "Which day?", options: ["Monday", "Friday"] };
    const { model: m, asked } = model([{ tool: "ask_person", input: question }]);
    await workNext(db, { model: m, web });
    const call = await waitingCall(id);
    expect(call?.preview).toEqual(question);
    await answerCall(db, "sam", call?.id ?? "", { yes: true, note: "Friday" });
    await workNext(db, { model: m, web });
    expect(asked[1]).toContain("Friday");
  });
});

describe("stopping and starting again", () => {
  const stale = () =>
    db.update(agentTask).set({ claimedAt: new Date(Date.now() - 5 * 60_000), status: "working" });

  it("carries on after a restart without doing things twice", async () => {
    const id = await start(`Write to ${maya.address}`);
    await workNext(db, { model: model([draftStep(maya.address)]).model, web });
    // As if the server went away right after it had saved the draft.
    const [task] = await db.select().from(agentTask);
    const upToCall = task?.messages.slice(0, 2);
    await db.update(agentTask).set({ messages: upToCall });
    await db.update(agentCall).set({ state: "working", output: null });
    await stale();
    const { model: m, asked } = model([{ text: "Saved." }]);
    await workNext(db, { model: m, web });
    expect(await drafts()).toHaveLength(1);
    expect(asked[0]).toContain("Draft ");
    expect((await show(id)).status).toBe("done");
  });

  it("does not repeat something when it cannot tell whether it happened", async () => {
    await updatePreferences(db, "sam", { agentAsks: "never" });
    await start("Later");
    const plan = { task: "Look again", start: "2099-01-01T09:00" };
    await workNext(db, { model: model([{ tool: "plan_task", input: plan }]).model, web });
    const task = (await db.select().from(agentTask)).find((t) => t.status === "done");
    const here = eq(agentTask.id, task?.id ?? "");
    await db
      .update(agentTask)
      .set({ messages: task?.messages.slice(0, 2) })
      .where(here);
    await db.update(agentCall).set({ state: "working", output: null });
    await db
      .update(agentTask)
      .set({ claimedAt: new Date(0), status: "working" })
      .where(here);
    const { model: m, asked } = model([{ text: "Checked." }]);
    await workNext(db, { model: m, web });
    expect(asked[0]).toContain("may or may not have happened");
    expect((await db.select().from(agentTask)).filter((t) => t.status === "planned")).toHaveLength(
      1,
    );
  });

  it("stops at once, and keeps mail that has not left", async () => {
    const id = await start("Work");
    const release: (() => void)[] = [];
    const { model: m } = model(
      [
        { tool: "save_list", input: { name: "people", rows: [{ name: "A" }, { name: "B" }] } },
        {
          tool: "for_each",
          input: {
            list: "people",
            instruction: "Find their town",
            fill_in: { town: "Town" },
            web: false,
          },
        },
      ],
      () =>
        new Promise((resolve) => {
          release.push(() => resolve({ town: "Pune" }));
        }),
    );
    const working = workNext(db, { model: m, web });
    await vi.waitFor(async () => expect((await show(id)).tables[0]?.columns).toContain("town"));
    await db.insert(outgoing).values({
      mailboxId: "work",
      taskId: id,
      status: "queued",
      sendAt: new Date(Date.now() + 1e6),
    });
    expect(await stopTask(db, "eve", id)).toBeNull();
    expect(await stopTask(db, "sam", id)).toEqual({ held: 1 });
    for (const go of release) go();
    await working;
    expect((await show(id)).status).toBe("stopped");
    expect((await drafts())[0]?.status).toBe("draft");
    expect(await workNext(db, { model: m, web })).toBe(false);
    // Writing again starts from what they say, not from what was stopped.
    await sayToTask(db, "sam", id, { text: "Never mind" });
    const next = model([{ text: "Fine." }]);
    await workNext(db, { model: next.model, web });
    expect(next.asked[0]).toMatch(/person stopped it.*Never mind/s);
  });

  it("starts planned tasks on time, and leaves the next one behind", async () => {
    const at = new Date(Date.now() + 3_600_000);
    const id = await start("Weekly summary", { startAt: at, repeat: "week" });
    const { model: m } = model([{ text: "Quiet week." }]);
    expect(await workNext(db, { model: m, web })).toBe(false);
    const later = new Date(at.getTime() + 60_000);
    expect(await workNext(db, { model: m, web, now: () => later })).toBe(true);
    expect((await show(id)).status).toBe("done");
    const next = (await db.select().from(agentTask)).find((t) => t.status === "planned");
    expect(next).toMatchObject({ title: "Weekly summary", repeat: "week" });
    expect(next?.startAt).toEqual(new Date(at.getTime() + 7 * 86_400_000));
  });
});

describe("many at once", () => {
  it("researches each row, writes to each person, and plans the sending", async () => {
    await updatePreferences(db, "sam", { sendPerDay: 40, sendWeekends: true });
    const people = Array.from(
      { length: 100 },
      (_, i) => `Person ${i},p${i}@many.example,Company ${i}`,
    );
    const data = Buffer.from(`Name,Email,Company\n${people.join("\n")}`);
    const file = await saveFile(db, "sam", { name: "People list.csv", mimeType: "text/csv", data });
    const id = await start("Write to all of them", { fileIds: [file.id] });
    const { model: m, asked } = model(
      [
        { tool: "read_file", input: { id: short(file.id) } },
        {
          tool: "for_each",
          input: {
            list: "people_list",
            instruction: "Look up the company and write a personal email from Sam",
            fill_in: { subject: "The subject", body: "The email" },
            web: true,
          },
        },
        {
          tool: "drafts_from_list",
          input: { list: "people_list", to: "email", subject: "subject", text: "body" },
        },
        { tool: "send_drafts", input: { list: "people_list" } },
        { text: "All planned." },
      ],
      (prompt) => {
        const n = prompt.match(/company: Company (\d+)/)?.[1];
        if (n === "7") throw new Error("model hiccup");
        return {
          subject: `About Company ${n}`,
          body: `Hi Person ${n},\n\nI like Company ${n}.\n\nSam`,
        };
      },
    );
    await workNext(db, { model: m, web, atOnce: 6 });
    expect(asked[1]).toContain("100 rows, columns name, email, company");
    expect(asked[2]).toContain("99 of 100 rows");
    expect(asked[3]).toContain("Made 99 drafts");
    const call = await waitingCall(id);
    const { emails, strangers } = (call?.preview ?? {}) as {
      emails: { subject: string }[];
      strangers: [];
    };
    expect(emails).toHaveLength(99);
    // The addresses are in the file the person gave.
    expect(strangers).toEqual([]);
    expect(new Set(emails.map((e) => e.subject)).size).toBe(99);
    expect(emails[0]).toMatchObject({
      subject: "About Company 0",
      to: [{ name: "Person 0", address: "p0@many.example" }],
    });
    await answerCall(db, "sam", call?.id ?? "", { yes: true });
    await workNext(db, { model: m, web });
    const sent = await drafts();
    expect(sent.filter((d) => d.status === "queued")).toHaveLength(99);
    const days = new Map<string, number>();
    for (const d of sent) {
      const day = d.sendAt?.toISOString().slice(0, 10) ?? "";
      days.set(day, (days.get(day) ?? 0) + 1);
      expect(d.sendAt?.getUTCHours()).toBeGreaterThanOrEqual(9);
      expect(d.sendAt?.getUTCHours()).toBeLessThan(18);
    }
    expect(Math.max(...days.values())).toBeLessThanOrEqual(40);
    const table = await getTable(db, "sam", id, "people_list");
    expect(table?.rows[7]?.problem).toBeTruthy();
    expect(table?.rows[8]).toMatchObject({ subject: "About Company 8", name: "Person 8" });
    expect(await getTable(db, "eve", id, "people_list")).toBeNull();
  }, 20_000);

  it("corrects its drafts instead of leaving old ones, and leaves the person's own alone", async () => {
    const id = await start("x");
    const own = await saveDraft(db, "sam", {
      id: crypto.randomUUID(),
      mailboxId: "work",
      to: [maya],
      cc: [],
      bcc: [],
      subject: "Mine",
      html: "<p>Mine</p>",
      track: false,
    });
    const two = {
      emails: [
        { to: maya.address, subject: "A", text: "One" },
        { to: maya.address, subject: "B", text: "Two" },
        { to: maya.address, text: "No subject" },
      ],
    };
    const first = model([{ tool: "write_drafts", input: two }]);
    await workNext(db, { model: first.model, web });
    expect(first.asked[1]).toContain("it needs a subject");
    const [a, b] = (await drafts())
      .filter((d) => d.taskId === id)
      .sort((x, y) => x.subject.localeCompare(y.subject));
    await sayToTask(db, "sam", id, { text: "Change A, drop the rest" });
    const change = {
      changes: [{ id: short(a?.id ?? ""), text: "Better" }],
      discard: [short(b?.id ?? ""), short(own?.id ?? "")],
    };
    await workNext(db, { model: model([{ tool: "change_drafts", input: change }]).model, web });
    expect((await drafts()).map((d) => `${d.subject} ${d.html}`).sort()).toEqual([
      "A <p>Better</p>",
      "Mine <p>Mine</p>",
    ]);
  });

  it("knows its mailbox however a model writes it, and no other", async () => {
    const [box] = await db.select().from(mailbox).where(eq(mailbox.userId, "sam"));
    const id = await start("x");
    const from = (as: string) => ({
      tool: "write_drafts",
      input: { emails: [{ to: maya.address, from: as, subject: as, text: "Hi" }] },
    });
    const { model: m, asked } = model([
      from(`Sam Rivera (${box?.address})`),
      from(`x${box?.address}`),
      { text: "Done." },
    ]);
    await workNext(db, { model: m, web });
    expect((await drafts()).filter((d) => d.taskId === id)).toMatchObject([
      { mailboxId: box?.id, subject: `Sam Rivera (${box?.address})` },
    ]);
    expect(asked[2]).toContain("there is no mailbox x");
  });

  it("never writes to the same person twice in one task", async () => {
    const id = await start("x");
    await workNext(db, { model: model([draftStep(maya.address)]).model, web });
    for (const round of [1, 2]) {
      await sayToTask(db, "sam", id, { text: `Again ${round} ${maya.address}` });
      await workNext(db, { model: model([draftStep(maya.address)]).model, web });
      const open = (await drafts()).filter((d) => d.status === "draft").map((d) => short(d.id));
      await sayToTask(db, "sam", id, { text: "Send" });
      await workNext(db, {
        model: model([{ tool: "send_drafts", input: { drafts: open } }]).model,
        web,
      });
      await answerCall(db, "sam", (await waitingCall(id))?.id ?? "", { yes: true });
      await workNext(db, { model: model([{ text: "." }]).model, web });
    }
    expect((await drafts()).filter((d) => d.status === "queued")).toHaveLength(1);
  });

  it("stops sending when addresses do not exist", async () => {
    const id = await start("x");
    const batch = { mailboxId: "work", taskId: id, to: [maya] };
    for (let i = 0; i < 3; i++) {
      const threadId = await receiveMail(db, "work", {
        subject: "x",
        from: maya,
        to: [],
        html: "x",
      });
      const failed = { address: maya.address, state: "failed" as const, reason: "Gone", at: "" };
      await db
        .update(message)
        .set({ outgoing: true, delivery: [failed], sentAt: new Date(Date.now() + 1000) })
        .where(eq(message.threadId, threadId));
      await db.insert(outgoing).values({ ...batch, status: "sent", threadId });
    }
    await db
      .insert(outgoing)
      .values({ ...batch, status: "queued", sendAt: new Date(Date.now() + 1e6) });
    await stopBouncing(db);
    expect((await drafts()).map((d) => d.status).sort()).toEqual(["draft", "sent", "sent", "sent"]);
    expect((await show(id)).events.at(-1)?.text).toContain("3 emails could not be delivered");
  });
});

describe("the pace", () => {
  const pace = { perDay: 3, fromHour: 9, toHour: 18, weekends: false, timeZone: "Asia/Kolkata" };
  it("keeps to the hours, the limit and the working days of the person", () => {
    // Friday 17:00 in India.
    const times = spread(5, new Date("2027-01-01T11:30:00Z"), pace);
    expect(times.map((t) => t.toISOString())).toEqual([
      "2027-01-01T11:30:00.000Z",
      "2027-01-01T11:50:00.000Z",
      "2027-01-01T12:10:00.000Z",
      "2027-01-04T03:30:00.000Z",
      "2027-01-04T06:30:00.000Z",
    ]);
  });
  it("counts what is already planned", () => {
    const planned = new Map([["2027-01-04", 2]]);
    const times = spread(2, new Date("2027-01-04T00:00:00Z"), pace, planned);
    expect(times.map((t) => t.toISOString().slice(0, 10))).toEqual(["2027-01-04", "2027-01-05"]);
  });
});

describe("growing", () => {
  it("offers a rule with the mail it would have caught, and keeps it for that mailbox", async () => {
    await start("Star everything from Maya", { mailboxId: "work" });
    const id = (await db.select().from(agentTask))[0]?.id ?? "";
    const input = { rule: "Star mail from Maya", from_address: maya.address, star: true };
    const { model: m, asked } = model([
      { tool: "make_rule", input: { rule: "Do something" } },
      { tool: "make_rule", input },
    ]);
    await workNext(db, { model: m, web });
    expect(asked[1]).toContain("Say what the rule does");
    const call = await waitingCall(id);
    expect(call?.preview).toMatchObject({ rule: { actionLabel: "Star" }, matches: [{ id: mail }] });
    await answerCall(db, "sam", call?.id ?? "", { yes: true });
    await workNext(db, { model: m, web });
    expect(await db.select().from(rule)).toMatchObject([
      { mailboxId: "work", fromAddress: maya.address, action: { starred: true } },
    ]);
  });

  it("remembers for the next task, once the person agrees", async () => {
    const id = await start("Remember I am vegetarian");
    const fact = { fact: "Is vegetarian" };
    const steps = [{ tool: "remember", input: fact }, { text: "Ok" }];
    const { model: first } = model(steps);
    await workNext(db, { model: first, web });
    expect(await db.select().from(agentMemory)).toEqual([]);
    await answerCall(db, "sam", (await waitingCall(id))?.id ?? "", { yes: true });
    await workNext(db, { model: first, web });
    expect(await db.select().from(agentMemory)).toMatchObject([
      { userId: "sam", text: "Is vegetarian" },
    ]);
    await start("Next");
    const { model: m, asked } = model([{ text: "Ok" }]);
    await workNext(db, { model: m, web });
    expect(asked[0]).toContain("Is vegetarian");
  });

  it("writes a tool, asks with the code and a try, and can use it afterwards", async () => {
    await updatePreferences(db, "sam", { agentAsks: "never" });
    const id = await start("Work out VAT");
    const tool = {
      name: "vat",
      description: "Adds VAT",
      inputs: { net: "Amount" },
      code: "return Math.round(input.net * 119) / 100",
      try_with: { net: 100 },
    };
    const { model: m, asked } = model([
      { tool: "make_tool", input: tool },
      { tool: "my_vat", input: { net: 50 } },
      { text: "59.50" },
    ]);
    await workNext(db, { model: m, web });
    const call = await waitingCall(id);
    expect(call?.preview).toMatchObject({ code: tool.code, tried: { result: "119" } });
    expect(await db.select().from(agentTool)).toEqual([]);
    await answerCall(db, "sam", call?.id ?? "", { yes: true });
    await workNext(db, { model: m, web });
    expect(asked[2]).toContain("59.5");
    expect((await show(id)).status).toBe("done");
  });
});
