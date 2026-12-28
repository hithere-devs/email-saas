import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it } from "vitest";
import { workNext } from "../../agent/run";
import { answerCall, getTask, startTask } from "../../agent/tasks";
import { prepareNext } from "../../ai/autopilot";
import { openEmbedded } from "../../db";
import {
  calendarEvent,
  calendarOffer,
  mailbox,
  outgoing,
  preferences,
  thread,
  user,
} from "../../db/schema";
import { receiveMail } from "../../mail/receive";
import { fakeAgent, fakeModel } from "../../test-model";
import { updateFeature } from "../settings";
import { createEvent } from "./change";
import { addOwnCalendar } from "./sources";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const zone = "Europe/Berlin";
const now = new Date("2027-01-04T07:00Z");
let boxId = "";
beforeEach(async () => {
  await db.delete(user);
  await db.insert(user).values({ id: "u", name: "Sam", email: "sam@x.example" });
  const [box] = await db
    .insert(mailbox)
    .values({ userId: "u", provider: "sample", name: "Sam", address: "sam@rivera.example" })
    .returning();
  boxId = box?.id ?? "";
  await db.insert(preferences).values({ userId: "u", timeZone: zone, undoSeconds: 0 });
  await updateFeature(db, "u", "calendar", { on: true });
  await addOwnCalendar(db, "u", "Mine");
});

async function run(steps: Parameters<typeof fakeAgent>[0], text = "Do it") {
  const { model, asked } = fakeAgent(steps);
  const { id } = await startTask(db, "u", { text });
  const go = () => workNext(db, { model, embed: null, atOnce: 1, room: 30_000, now: () => now });
  await go();
  return { id, go, asked, last: () => asked.at(-1) ?? "" };
}
const waiting = async (id: string) => {
  const task = await getTask(db, "u", id);
  return task?.events.flatMap((e) => (e.call?.state === "waiting" ? [e.call] : [])) ?? [];
};

it("plans something in the person's own calendar at once, on their clock", async () => {
  const task = await run([
    {
      tool: "create_event",
      input: { title: "Write report", start: "2027-01-05T10:00", end: "2027-01-05T12:00" },
    },
    { tool: "read_calendar", input: {} },
    { text: "Done." },
  ]);
  const [event] = await db.select().from(calendarEvent);
  expect(event).toMatchObject({ title: "Write report", startAt: new Date("2027-01-05T09:00Z") });
  expect(task.last()).toContain("Tuesday 5 January, 10am to 12pm: Write report");
});

it("asks before anyone is invited, shows who and when, and does nothing after a no", async () => {
  const invite = {
    tool: "create_event",
    input: { title: "Budget", start: "2027-01-05T10:00", guests: ["Maya Chen <maya@x.example>"] },
  };
  const task = await run([invite, { text: "Fine." }]);
  const [call] = await waiting(task.id);
  expect(call?.preview).toMatchObject({
    title: "Budget",
    text: expect.stringContaining("Tuesday 5 January, 10am to 10:30am (Central European Time)"),
    guests: ["Maya Chen"],
  });
  expect(await db.select().from(calendarEvent)).toHaveLength(0);
  await answerCall(db, "u", call?.id ?? "", { yes: false });
  await task.go();
  expect(await db.select().from(calendarEvent)).toHaveLength(0);
  expect(await db.select().from(outgoing)).toHaveLength(0);

  const again = await run([invite, { text: "Invited." }]);
  const [second] = await waiting(again.id);
  await answerCall(db, "u", second?.id ?? "", { yes: true });
  await again.go();
  expect(await db.select().from(calendarEvent)).toHaveLength(1);
  expect(await db.select().from(outgoing)).toMatchObject([{ subject: "Invitation: Budget" }]);
});

it("finds free time around what others cannot, and moves only one time of a series", async () => {
  const { id } = await createEvent(
    db,
    "u",
    {
      title: "Check-in",
      when: {
        allDay: false,
        start: new Date("2027-01-05T08:00Z"),
        end: new Date("2027-01-05T09:00Z"),
      },
      repeat: "FREQ=DAILY;COUNT=3",
    },
    { tell: false },
  );
  const event = `${id.slice(0, 8)}@2027-01-06T08:00:00.000Z`;
  const task = await run([
    {
      tool: "find_free_times",
      input: {
        minutes: 60,
        from: "2027-01-05",
        to: "2027-01-05",
        latest: "13:00",
        not: [{ start: "2027-01-05T11:00", end: "2027-01-05T12:00" }],
      },
    },
    { tool: "change_event", input: { event, which: "one", start: "2027-01-06T15:00" } },
    { text: "Done." },
  ]);
  expect(task.asked.join()).toContain("10am to 11am; Tuesday 5 January, 12pm to 1pm");
  const rows = await db
    .select()
    .from(calendarEvent)
    .where(eq(calendarEvent.uid, (await db.select().from(calendarEvent))[0]?.uid ?? ""));
  expect(rows.map((r) => [r.original, r.startAt.toISOString()]).sort()).toEqual([
    ["", "2027-01-05T08:00:00.000Z"],
    ["2027-01-06T08:00:00.000Z", "2027-01-06T14:00:00.000Z"],
  ]);
});

it("is not offered while the feature is off", async () => {
  await updateFeature(db, "u", "calendar", { on: false });
  const task = await run([{ tool: "read_calendar", input: {} }, { text: "I can't." }]);
  expect(task.last()).toContain("unavailable tool 'read_calendar'");
});

it("gives real free times to the model that prepares answers, and remembers which it used", async () => {
  const threadId = await receiveMail(db, boxId, {
    subject: "Call?",
    from: { name: "Nadia", address: "nadia@x.example" },
    to: [{ name: "Sam", address: "sam@rivera.example" }],
    html: "<p>When can we talk?</p>",
    sentAt: now,
  });
  const slot = "Monday 4 January at 12pm";
  const answer = {
    lane: "reply",
    ask: "Give Nadia a time",
    summary: "Nadia wants a call.",
    dueSaid: null,
    dueAt: null,
    choices: [{ label: "Offer a time", clash: null, reply: `Hi Nadia, how about ${slot}? Sam` }],
    rules: [],
  };
  const { model, asked } = fakeModel([answer]);
  await prepareNext(db, model, { now });
  expect(asked[0]).toContain(`write each one exactly like this:\\n- `);
  expect(asked[0]).toContain(slot);
  const [row] = await db.select().from(thread).where(eq(thread.id, threadId));
  expect(row?.choices).toHaveLength(1);
  expect((await db.select().from(calendarOffer)).map((o) => o.times.map((t) => t.text))).toEqual([
    [slot],
  ]);

  // With the feature off the model is asked exactly what it was asked before.
  await updateFeature(db, "u", "calendar", { on: false });
  await db.update(thread).set({ preparedAt: null });
  await prepareNext(db, model, { now });
  expect(asked[1]).not.toContain("calendar. Use it only");
});
