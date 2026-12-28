import { desc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET = "test-only-secret-that-is-long-enough";
});

import { openEmbedded } from "../../db";
import {
  account,
  calendar,
  calendarEvent,
  calendarMail,
  calendarOffer,
  calendarSource,
  type EventAnswer,
  mailbox,
  message,
  outgoing,
  preferences,
  thread,
  user,
} from "../../db/schema";
import { queueDraft, saveDraft, sendDue } from "../../mail/outbox";
import { receiveMail } from "../../mail/receive";
import { updateFeature } from "../settings";
import { answerEvent, changeEvent, createEvent, deleteEvent } from "./change";
import { findEvent, happenings } from "./events";
import { FakeCalendar } from "./fake";
import { freeNote, freeTimes, holdOffers, releaseOffers, rememberOffer, takenTimes } from "./free";
import { CalendarProblem } from "./google";
import { readCalendar, writeCalendar } from "./ics";
import {
  answerInvitation,
  invitation,
  proposeOther,
  readInvitations,
  waitingForAnswer,
} from "./invites";
import { ensureSample } from "./sample";
import {
  addFeed,
  addOwnCalendar,
  connectGoogleCalendar,
  listSources,
  syncNextSource,
} from "./sources";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const zone = "Europe/Berlin";
// A Monday morning, long before the clocks change.
const now = new Date("2027-01-04T07:00Z");
const me = { name: "Sam", address: "sam@gmail.example" };
const maya = { name: "Maya", address: "maya@x.example" };
let google: FakeCalendar;
let boxId = "";
const ways = () => ({ connect: () => google.client(), now });
const at = (text: string) => new Date(`${text}Z`);

beforeEach(async () => {
  await db.delete(user);
  google = new FakeCalendar();
  await db.insert(user).values([
    { id: "u", name: "Sam", email: "sam@x.example" },
    { id: "v", name: "Vera", email: "vera@x.example" },
  ]);
  await db.insert(account).values({
    id: "a",
    accountId: "g",
    providerId: "google",
    userId: "u",
    scope: "openid,https://www.googleapis.com/auth/calendar.events",
  });
  const [box] = await db
    .insert(mailbox)
    .values({ userId: "u", provider: "sample", ...me, accountId: "a" })
    .returning();
  boxId = box?.id ?? "";
  await db.insert(preferences).values({ userId: "u", timeZone: zone, undoSeconds: 0 });
  await updateFeature(db, "u", "calendar", { on: true });
});

const list = (from: string, to: string, more = {}) =>
  happenings(db, "u", { from: at(from), to: at(to), zone, ...more });
const titles = async (from: string, to: string) =>
  (await list(from, to)).map((h) => `${h.start.toISOString().slice(0, 16)} ${h.title}`);
async function connect() {
  await connectGoogleCalendar(db, "u", ways());
  while (await syncNextSource(db, ways()));
}
const here = async (name = "Mine", userId = "u") => (await addOwnCalendar(db, userId, name)).id;
const timed = (start: string, end: string) => ({
  allDay: false as const,
  start: at(start),
  end: at(end),
});

describe("Google Calendar", () => {
  it("brings in calendars and events, then only what changed", async () => {
    google.put({
      id: "one",
      summary: "Lunch",
      start: { dateTime: "2027-01-05T12:00:00+01:00" },
      end: { dateTime: "2027-01-05T13:00:00+01:00" },
    });
    google.put(
      { summary: "Epiphany", start: { date: "2027-01-06" }, end: { date: "2027-01-07" } },
      "holidays",
    );
    await connect();
    const found = await list("2027-01-04T00:00", "2027-01-10T00:00");
    expect(found.map((h) => h.title)).toEqual(["Lunch", "Epiphany"]);
    // The whole day begins at midnight where the person is.
    expect(found[1]).toMatchObject({
      allDay: true,
      day: "2027-01-06",
      start: at("2027-01-05T23:00"),
    });
    const calendars = await db.select().from(calendar).orderBy(desc(calendar.main));
    expect(calendars.map((c) => [c.name, c.canWrite, c.busy, c.main])).toEqual([
      ["Sam", true, true, true],
      ["Holidays", false, false, false],
    ]);

    google.put({ id: "one", summary: "Late lunch" });
    google.requests = [];
    await db.update(calendarSource).set({ nextSyncAt: null });
    await syncNextSource(db, ways());
    expect(google.requests.every((r) => !r.includes("timeMin"))).toBe(true);
    expect(await titles("2027-01-05T00:00", "2027-01-06T00:00")).toContain(
      "2027-01-05T11:00 Late lunch",
    );
    google.put({ id: "one", status: "cancelled" });
    await db.update(calendarSource).set({ nextSyncAt: null });
    await syncNextSource(db, ways());
    expect(await db.select().from(calendarEvent)).toHaveLength(1);
  });

  it("follows a series with one time moved and one cancelled, across the change of the clocks", async () => {
    google.put({
      id: "week",
      summary: "Check-in",
      start: { dateTime: "2027-03-22T09:00:00+01:00", timeZone: zone },
      end: { dateTime: "2027-03-22T09:30:00+01:00", timeZone: zone },
      recurrence: ["RRULE:FREQ=WEEKLY"],
    });
    google.put({
      id: "week_x",
      iCalUID: "week@google.com",
      summary: "Check-in, later",
      recurringEventId: "week",
      originalStartTime: { dateTime: "2027-03-29T09:00:00+02:00" },
      start: { dateTime: "2027-03-30T15:00:00+02:00" },
      end: { dateTime: "2027-03-30T15:30:00+02:00" },
    });
    google.put({
      id: "week_y",
      recurringEventId: "week",
      status: "cancelled",
      originalStartTime: { dateTime: "2027-04-05T09:00:00+02:00" },
    });
    await connect();
    expect(await titles("2027-03-20T00:00", "2027-04-13T00:00")).toEqual([
      "2027-03-22T08:00 Check-in",
      "2027-03-30T13:00 Check-in, later",
      "2027-04-12T07:00 Check-in",
    ]);
    // The moved time leaves its old place empty, also when only that week is looked at.
    expect(await titles("2027-03-29T00:00", "2027-03-30T00:00")).toEqual([]);
  });

  it("reads everything again when Google has forgotten the bookmark, and drops what is gone", async () => {
    const day = { start: { date: "2027-01-05" }, end: { date: "2027-01-06" } };
    google.put({ id: "a", summary: "Stays", ...day });
    google.put({ id: "b", summary: "Goes", ...day });
    await connect();
    google.events.set(
      "sam@gmail.example",
      [google.get("a")].flatMap((e) => e ?? []),
    );
    google.oldest = 100;
    await db.update(calendarSource).set({ nextSyncAt: null });
    await syncNextSource(db, ways());
    expect((await db.select().from(calendarEvent)).map((e) => e.title)).toEqual(["Stays"]);
  });

  it("says who can put it right when Google refuses", async () => {
    const refuse = (status: number, reason: string) => () =>
      Response.json({ error: { errors: [{ reason }] } }, { status });
    google.before = refuse(403, "accessNotConfigured");
    await expect(connectGoogleCalendar(db, "u", ways())).rejects.toThrow("API is not turned on");
    google.before = refuse(403, "insufficientPermissions");
    await expect(connectGoogleCalendar(db, "u", ways())).rejects.toThrow("tick both boxes");
    google.before = () => undefined;
    await connect();
    google.before = refuse(401, "authError");
    await db.update(calendarSource).set({ nextSyncAt: null });
    await syncNextSource(db, ways());
    expect((await listSources(db, "u")).sources[0]).toMatchObject({ state: "reconnect" });
    // Nothing keeps asking until the person connects it again.
    expect(await syncNextSource(db, ways())).toBe(false);
  });

  it("does not sync, and connects nothing, without the permission or while it is off", async () => {
    await db.update(account).set({ scope: "openid,https://www.googleapis.com/auth/gmail.modify" });
    await expect(connectGoogleCalendar(db, "u", ways())).rejects.toThrow("Your mail keeps working");
    await db.update(account).set({ scope: "https://www.googleapis.com/auth/calendar.events" });
    await connectGoogleCalendar(db, "u", ways());
    await updateFeature(db, "u", "calendar", { on: false });
    expect(await syncNextSource(db, ways())).toBe(false);
  });

  it("creates with guests and a call, and only tells people when asked to", async () => {
    await connect();
    const event = {
      title: "Plan",
      when: timed("2027-01-05T09:00", "2027-01-05T10:00"),
      guests: [maya],
      videoLink: true,
    };
    const { id, mail } = await createEvent(db, "u", event, { tell: false, ways: ways() });
    expect(google.told).toEqual([]);
    expect(mail).toBeNull();
    const found = await findEvent(db, "u", id);
    expect(found?.event).toMatchObject({ link: "https://meet.google.com/new-call", mine: true });
    await changeEvent(db, "u", id, { title: "Plan B" }, { tell: true, ways: ways() });
    expect(google.told).toEqual(["changed maya@x.example"]);
    // Only what changed was sent.
    const saved = google.get(found?.event.externalId ?? "");
    expect(saved).toMatchObject({ summary: "Plan B", hangoutLink: expect.any(String) });
    await deleteEvent(db, "u", id, { tell: true, ways: ways() });
    expect(google.told).toHaveLength(2);
    expect(await list("2027-01-05T00:00", "2027-01-06T00:00")).toEqual([]);
  });

  it("changes one time of a series, and later all the ones after it", async () => {
    await connect();
    const { id } = await createEvent(
      db,
      "u",
      {
        title: "Check-in",
        when: timed("2027-01-05T08:00", "2027-01-05T08:30"),
        repeat: "FREQ=WEEKLY",
      },
      { tell: false, ways: ways() },
    );
    await changeEvent(
      db,
      "u",
      id,
      { when: timed("2027-01-12T12:00", "2027-01-12T12:30") },
      { original: "2027-01-12T08:00:00.000Z", scope: "one", tell: false, ways: ways() },
    );
    await changeEvent(
      db,
      "u",
      id,
      { title: "New check-in" },
      { original: "2027-01-26T08:00:00.000Z", scope: "after", tell: false, ways: ways() },
    );
    expect(await titles("2027-01-04T00:00", "2027-02-05T00:00")).toEqual([
      "2027-01-05T08:00 Check-in",
      "2027-01-12T12:00 Check-in",
      "2027-01-19T08:00 Check-in",
      "2027-01-26T08:00 New check-in",
      "2027-02-02T08:00 New check-in",
    ]);
    // And a fresh look at Google gives the same picture.
    await db.update(calendarSource).set({ nextSyncAt: null });
    await syncNextSource(db, ways());
    expect(await titles("2027-01-04T00:00", "2027-01-20T00:00")).toEqual([
      "2027-01-05T08:00 Check-in",
      "2027-01-12T12:00 Check-in",
      "2027-01-19T08:00 Check-in",
    ]);
  });
});

describe("calendars kept here", () => {
  const weekly = (more = {}) =>
    createEvent(
      db,
      "u",
      {
        title: "Run",
        when: timed("2027-01-05T17:00", "2027-01-05T18:00"),
        repeat: "FREQ=WEEKLY;BYDAY=TU",
        timeZone: zone,
        ...more,
      },
      { tell: false },
    );

  it("moves a whole series to another day and hour, with what was special about it", async () => {
    await here();
    const { id } = await weekly();
    await deleteEvent(db, "u", id, {
      original: "2027-01-12T17:00:00.000Z",
      scope: "one",
      tell: false,
    });
    await changeEvent(
      db,
      "u",
      id,
      { when: timed("2027-01-20T18:00", "2027-01-20T19:30") },
      { original: "2027-01-19T17:00:00.000Z", scope: "all", tell: false },
    );
    expect(await titles("2027-01-04T00:00", "2027-01-30T00:00")).toEqual([
      "2027-01-06T18:00 Run",
      "2027-01-20T18:00 Run",
      "2027-01-27T18:00 Run",
    ]);
  });

  it("keeps whole days on their day when the person travels", async () => {
    await here();
    await createEvent(
      db,
      "u",
      { title: "Lisbon", when: { allDay: true, day: "2027-01-08", lastDay: "2027-01-10" } },
      { tell: false },
    );
    for (const place of ["Asia/Tokyo", "America/Los_Angeles"]) {
      const [trip] = await list("2027-01-09T00:00", "2027-01-09T12:00", { zone: place });
      expect(trip).toMatchObject({ day: "2027-01-08", lastDay: "2027-01-10" });
    }
  });

  it("cannot be reached by someone else", async () => {
    await here();
    const { id } = await weekly();
    expect(await findEvent(db, "v", id)).toBeNull();
    await expect(deleteEvent(db, "v", id, { tell: false })).rejects.toThrow(CalendarProblem);
    expect(
      await happenings(db, "v", { from: at("2027-01-01T00:00"), to: at("2027-02-01T00:00"), zone }),
    ).toEqual([]);
  });

  it("invites guests by mail, takes their answers, and only from themselves", async () => {
    await here();
    const { id, mail } = await createEvent(
      db,
      "u",
      { title: "Plan", when: timed("2027-01-05T09:00", "2027-01-05T10:00"), guests: [maya] },
      { tell: true },
    );
    expect(mail?.to).toMatchObject([maya]);
    const [letter] = await db.select().from(outgoing);
    expect(letter).toMatchObject({ subject: "Invitation: Plan", calendar: { method: "REQUEST" } });
    const [sent] = readCalendar(letter?.calendar?.ics ?? "")?.events ?? [];
    if (!sent) throw new Error("No invitation was sent.");
    expect(sent.organizer?.address).toBe(me.address);

    const reply = (from: typeof maya, answer: EventAnswer, who = from) =>
      receiveMail(db, boxId, {
        subject: "Answer",
        from,
        to: [me],
        html: "<p>x</p>",
        calendar: writeCalendar("REPLY", { ...sent, guests: [{ ...who, answer }] }).ics,
      });
    // Someone who says that Maya declined is not Maya.
    await reply({ name: "Eve", address: "eve@x.example" }, "no", maya);
    await readInvitations(db);
    expect((await findEvent(db, "u", id))?.event.guests[0]?.answer).toBe("none");
    await reply(maya, "yes");
    await readInvitations(db);
    expect((await findEvent(db, "u", id))?.event.guests[0]?.answer).toBe("yes");

    // Another time asks everyone again. The number tells calendars which version is newer.
    await changeEvent(
      db,
      "u",
      id,
      { when: timed("2027-01-06T09:00", "2027-01-06T10:00") },
      { tell: true },
    );
    const moved = (await findEvent(db, "u", id))?.event;
    expect(moved).toMatchObject({ sequence: 1, guests: [{ answer: "none" }] });
    // Her answer to the old time comes late and counts for nothing.
    await reply(maya, "yes");
    await readInvitations(db);
    expect((await findEvent(db, "u", id))?.event.guests[0]?.answer).toBe("none");
  });
});

const fromMaya = {
  uid: "plan@x.example",
  original: "",
  sequence: 0,
  title: "Budget",
  description: "",
  place: "Room 1",
  link: null,
  allDay: false,
  startAt: at("2027-01-05T09:00"),
  endAt: at("2027-01-05T10:00"),
  timeZone: zone,
  rules: [],
  organizer: maya,
  guests: [{ ...me, answer: "none" as const }],
};
async function mailed(
  method: "REQUEST" | "CANCEL",
  change: Partial<typeof fromMaya> = {},
  from = maya,
  stamp = new Date(),
) {
  const threadId = await receiveMail(db, boxId, {
    subject: "Invitation: Budget",
    from,
    to: [me],
    html: "<p>You are invited</p>",
    automated: true,
    calendar: writeCalendar(method, { ...fromMaya, ...change }, stamp).ics,
  });
  await readInvitations(db, ways(), now);
  const [found] = await db.select().from(message).where(eq(message.threadId, threadId));
  return { threadId, messageId: found?.id ?? "" };
}

describe("invitations in mail", () => {
  it("shows what it collides with, and answers by mail when no Google calendar is there", async () => {
    await here();
    await createEvent(
      db,
      "u",
      { title: "Dentist", when: timed("2027-01-05T09:30", "2027-01-05T10:15") },
      { tell: false },
    );
    const { messageId, threadId } = await mailed("REQUEST");
    const card = await invitation(db, "u", messageId, now);
    expect(card).toMatchObject({ state: "open", title: "Budget", answer: null });
    expect(card?.clashes.map((h) => h.title)).toEqual(["Dentist"]);
    expect(await waitingForAnswer(db, "u", now)).toHaveLength(1);
    // Not anyone else's business.
    expect(await invitation(db, "v", messageId, now)).toBeNull();

    const { mail } = await answerInvitation(db, "u", messageId, { answer: "yes", note: "Gladly" });
    expect(mail?.to).toMatchObject([maya]);
    const [letter] = await db.select().from(outgoing);
    const [reply] = readCalendar(letter?.calendar?.ics ?? "")?.events ?? [];
    expect(letter?.calendar?.method).toBe("REPLY");
    expect(reply).toMatchObject({
      uid: fromMaya.uid,
      sequence: 0,
      guests: [{ address: me.address, answer: "yes" }],
    });
    expect((await list("2027-01-05T00:00", "2027-01-06T00:00")).map((h) => h.title)).toEqual([
      "Budget",
      "Dentist",
    ]);
    expect(await invitation(db, "u", messageId, now)).toMatchObject({ answer: "yes" });
    expect(await waitingForAnswer(db, "u", now)).toEqual([]);
    const [done] = await db.select().from(thread).where(eq(thread.id, threadId));
    expect(done?.status).toBe("done");
  });

  it("answers through Google when the event is on that calendar", async () => {
    await connect();
    google.put({
      id: "inv",
      iCalUID: fromMaya.uid,
      summary: "Budget",
      organizer: { email: maya.address },
      start: { dateTime: "2027-01-05T10:00:00+01:00" },
      end: { dateTime: "2027-01-05T11:00:00+01:00" },
      attendees: [
        { email: "omar@x.example", responseStatus: "accepted" },
        { email: me.address, self: true, responseStatus: "needsAction" },
      ],
    });
    const { messageId } = await mailed("REQUEST");
    // It was not synced yet, so Google is asked for it.
    const { mail } = await answerInvitation(db, "u", messageId, { answer: "maybe", ways: ways() });
    expect(mail).toBeNull();
    expect(await db.select().from(outgoing)).toHaveLength(0);
    expect(google.get("inv")?.attendees).toEqual([
      { email: "omar@x.example", responseStatus: "accepted" },
      expect.objectContaining({ email: me.address, responseStatus: "tentative" }),
    ]);
    expect(google.told).toHaveLength(1);
  });

  it("takes a newer version from the organizer, and asks again when the time moved", async () => {
    await here();
    const first = await mailed("REQUEST");
    await answerInvitation(db, "u", first.messageId, { answer: "yes" });
    const moved = { startAt: at("2027-01-07T09:00"), endAt: at("2027-01-07T10:00") };
    const second = await mailed("REQUEST", { sequence: 1, ...moved });
    expect(await invitation(db, "u", first.messageId, now)).toMatchObject({
      state: "old",
      newer: second.threadId,
    });
    expect(await invitation(db, "u", second.messageId, now)).toMatchObject({
      state: "open",
      answer: null,
      before: fromMaya.startAt,
    });
    expect(await titles("2027-01-04T00:00", "2027-01-09T00:00")).toEqual([
      "2027-01-07T09:00 Budget",
    ]);
    await expect(answerInvitation(db, "u", first.messageId, { answer: "yes" })).rejects.toThrow(
      "newer version",
    );
    const off = await mailed("CANCEL", { sequence: 2, ...moved });
    expect(await invitation(db, "u", off.messageId, now)).toMatchObject({ state: "cancelled" });
    expect(await titles("2027-01-04T00:00", "2027-01-09T00:00")).toEqual([]);
  });

  it("lets nobody else change or cancel it, and no older mail either", async () => {
    await here();
    const first = await mailed("REQUEST", { sequence: 3 });
    await answerInvitation(db, "u", first.messageId, { answer: "yes" });
    const eve = { name: "Maya", address: "eve@x.example" };
    const forged = await mailed("CANCEL", { sequence: 9 }, eve);
    expect(await invitation(db, "u", forged.messageId, now)).toMatchObject({ stranger: true });
    await mailed("REQUEST", { sequence: 9, title: "Pay here" }, eve);
    await mailed("CANCEL", { sequence: 1 });
    expect(await titles("2027-01-04T00:00", "2027-01-09T00:00")).toEqual([
      "2027-01-05T09:00 Budget",
    ]);
    expect(await invitation(db, "u", first.messageId, now)).toMatchObject({ state: "open" });
    const kept = await db.select().from(calendarMail);
    expect(kept.map((m) => m.ignored).sort()).toEqual(["old", "stranger", "stranger", null].sort());
  });

  it("asks for another time in a way calendars understand", async () => {
    await here();
    const { messageId } = await mailed("REQUEST");
    await proposeOther(db, "u", messageId, {
      start: at("2027-01-06T13:00"),
      end: at("2027-01-06T14:00"),
    });
    const [letter] = await db.select().from(outgoing);
    expect(letter?.calendar?.method).toBe("COUNTER");
    expect(readCalendar(letter?.calendar?.ics ?? "")?.events[0]?.startAt).toEqual(
      at("2027-01-06T13:00"),
    );
    expect(letter?.html).toContain("Wednesday 6 January");
    expect(await invitation(db, "u", messageId, now)).toMatchObject({ answer: "maybe" });
  });

  it("puts them on the calendar as a maybe when that was chosen, without telling anyone", async () => {
    await here();
    await updateFeature(db, "u", "calendar", { settings: { invites: "tentative" } });
    await mailed("REQUEST");
    expect(await list("2027-01-05T00:00", "2027-01-06T00:00")).toMatchObject([
      { title: "Budget", answer: "none", mine: false },
    ]);
    expect(await db.select().from(outgoing)).toHaveLength(0);
    expect(await waitingForAnswer(db, "u", now)).toHaveLength(1);
  });

  it("answers from the calendar itself, for one time of a series", async () => {
    await here();
    await updateFeature(db, "u", "calendar", { settings: { invites: "tentative" } });
    await mailed("REQUEST", { rules: ["RRULE:FREQ=WEEKLY;COUNT=3"] as never });
    const [one] = await list("2027-01-12T00:00", "2027-01-13T00:00");
    await answerEvent(db, "u", one?.id ?? "", {
      answer: "no",
      original: one?.original,
      scope: "one",
    });
    expect(await titles("2027-01-04T00:00", "2027-02-01T00:00")).toEqual([
      "2027-01-05T09:00 Budget",
      "2027-01-19T09:00 Budget",
    ]);
    const [letter] = await db.select().from(outgoing);
    expect(letter?.calendar?.ics).toContain("RECURRENCE-ID");
  });
});

describe("free time", () => {
  const starts = async (limits = {}) =>
    (await freeTimes(db, "u", limits, now)).days.flatMap((d) =>
      d.slots.map((s) => s.start.toISOString().slice(5, 16)),
    );

  it("keeps to working hours, notice, buffers and what is planned", async () => {
    await here();
    await createEvent(
      db,
      "u",
      { title: "Busy", when: timed("2027-01-04T12:00", "2027-01-04T14:00") },
      { tell: false },
    );
    const hours = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
      on: d === 1 || d === 2,
      from: 9 * 60,
      to: 17 * 60,
    }));
    const settings = { hours, length: 60, step: 60, notice: 3, before: 30, after: 0, ahead: 1 };
    await updateFeature(db, "u", "calendar", { settings });
    // 8:00 there now, so from 11:00. Busy from 13:00 to 15:00, and half an hour before each start.
    expect(await starts({ toDay: "2027-01-04" })).toEqual([
      "01-04T10:00",
      "01-04T11:00",
      "01-04T15:00",
    ]);
    // One meeting that day is enough.
    await updateFeature(db, "u", "calendar", { settings: { perDay: 1 } });
    expect(await starts({ toDay: "2027-01-04" })).toEqual([]);
    expect(await starts({ fromDay: "2027-01-05", earliest: 15 * 60 })).toEqual([
      "01-05T14:00",
      "01-05T15:00",
    ]);
  });

  it("does not count free events, and maybes only when asked to", async () => {
    await here();
    const { id } = await createEvent(
      db,
      "u",
      { title: "Maybe", when: timed("2027-01-05T09:00", "2027-01-05T16:00") },
      { tell: false },
    );
    await db.update(calendarEvent).set({ answer: "maybe", mine: false });
    const day = { fromDay: "2027-01-05", toDay: "2027-01-05" };
    const busy = (await starts(day)).length;
    await updateFeature(db, "u", "calendar", { settings: { tentativeBusy: false } });
    expect((await starts(day)).length).toBeGreaterThan(busy);
    await db.update(calendarEvent).set({ answer: null, free: true, mine: true });
    expect((await starts(day)).length).toBeGreaterThan(busy);
    expect(id).toBeTruthy();
  });

  it("spreads what it suggests over days", async () => {
    await here();
    const { suggested } = await freeTimes(db, "u", {}, now);
    expect(new Set(suggested.map((s) => s.start.toISOString().slice(0, 10))).size).toBe(3);
  });

  it("notices when an offered time was taken before the mail is sent", async () => {
    await here();
    const note = await freeNote(db, "u", now);
    const [first, second] = note?.times ?? [];
    if (!first || !second) throw new Error("No times were offered.");
    expect(note?.text).toContain(first.text);
    const threadId = await receiveMail(db, boxId, {
      subject: "When?",
      from: maya,
      to: [me],
      html: "<p>When?</p>",
    });
    await rememberOffer(db, "u", { threadId, times: [first, second] });
    const text = `How about ${first.text}?`;
    expect(await takenTimes(db, "u", { threadId, text }, now)).toEqual([]);
    await createEvent(
      db,
      "u",
      {
        title: "Quick call",
        when: { allDay: false, start: new Date(first.start), end: new Date(first.end) },
      },
      { tell: false },
    );
    expect(await takenTimes(db, "u", { threadId, text }, now)).toEqual([first.text]);
    // The second time is free, and it is not in the text anyway.
    expect(await takenTimes(db, "u", { threadId, text: second.text }, now)).toEqual([]);
  });

  it("holds offered times once the mail has left, and gives them back when one is picked", async () => {
    await here();
    await updateFeature(db, "u", "calendar", { settings: { hold: true, holdDays: 2 } });
    const real = new Date();
    const note = await freeNote(db, "u", real);
    const id = crypto.randomUUID();
    const letter = `<p>Hi</p><p>${note?.times.map((t) => t.text).join("<br>")}</p>`;
    await saveDraft(db, "u", {
      id,
      mailboxId: boxId,
      to: [maya],
      cc: [],
      bcc: [],
      subject: "Times",
      html: letter,
      track: false,
    });
    await rememberOffer(db, "u", { draftId: id, times: note?.times ?? [] });
    await holdOffers(db, {}, real);
    expect(await db.select().from(calendarEvent)).toHaveLength(0);
    await queueDraft(db, "u", id);
    await sendDue(db);
    await holdOffers(db, {}, real);
    const held = await db.select().from(calendarEvent);
    expect(held.map((h) => [h.title, h.status])).toEqual(
      Array(3).fill(["Held: Maya", "tentative"]),
    );
    // Its own holds do not make an offer look taken.
    expect(await takenTimes(db, "u", { draftId: id, text: letter }, real)).toEqual([]);
    await createEvent(
      db,
      "u",
      {
        title: "Call",
        when: { allDay: false, start: held[0]?.startAt as Date, end: held[0]?.endAt as Date },
      },
      { tell: false, threadId: held[0]?.threadId },
    );
    expect((await db.select().from(calendarEvent)).map((e) => e.title)).toEqual(["Call"]);
    expect((await db.select().from(calendarOffer))[0]?.state).toBe("done");
  });

  it("gives held times back after some days", async () => {
    await here();
    const { id } = await createEvent(
      db,
      "u",
      { title: "Held", when: timed("2027-02-05T09:00", "2027-02-05T10:00") },
      { tell: false },
    );
    await db
      .update(calendarEvent)
      .set({ heldUntil: at("2027-01-03T00:00"), offerId: "x" })
      .where(eq(calendarEvent.id, id));
    await releaseOffers(db, "u", { now });
    expect(await db.select().from(calendarEvent)).toHaveLength(0);
  });

  it("says nothing to the model while the feature or the setting is off", async () => {
    await here();
    await updateFeature(db, "u", "calendar", { settings: { autopilot: false } });
    expect(await freeNote(db, "u", now)).toBeNull();
    await updateFeature(db, "u", "calendar", { on: false, settings: { autopilot: true } });
    expect(await freeNote(db, "u", now)).toBeNull();
  });
});

describe("calendars by address", () => {
  const file = (title: string, uid = "f1") =>
    `BEGIN:VCALENDAR\nX-WR-CALNAME:Club\nX-WR-TIMEZONE:Europe/London\nBEGIN:VEVENT\nUID:${uid}\nDTSTART:20270105T180000\nDTEND:20270105T190000\nSUMMARY:${title}\nEND:VEVENT\nEND:VCALENDAR`;

  it("reads one, keeps its address secret, and follows it", async () => {
    let text = file("Chess");
    const download = async () => ({ text, etag: "1" });
    await addFeed(db, "u", { url: "webcal://club.example/secret.ics" }, { download });
    const [source] = await db.select().from(calendarSource);
    expect(source?.secret).not.toContain("secret.ics");
    expect(JSON.stringify(await listSources(db, "u"))).not.toContain("secret.ics");
    // London time, because the file says so.
    expect(await titles("2027-01-05T00:00", "2027-01-06T00:00")).toEqual([
      "2027-01-05T18:00 Chess",
    ]);
    text = file("Go", "f2");
    await syncNextSource(db, { download, now: new Date(Date.now() + 86_400_000) });
    expect(await titles("2027-01-05T00:00", "2027-01-06T00:00")).toEqual(["2027-01-05T18:00 Go"]);
    const [event] = await db.select().from(calendarEvent);
    await expect(deleteEvent(db, "u", event?.id ?? "", { tell: false })).rejects.toThrow(
      "only be read",
    );
  });

  it("refuses a page that is no calendar, and addresses inside the network", async () => {
    const download = async () => ({ text: "<html>", etag: null });
    await expect(addFeed(db, "u", { url: "https://x.example/a" }, { download })).rejects.toThrow(
      "no calendar at that address",
    );
    await expect(addFeed(db, "u", { url: "http://127.0.0.1:4000/a.ics" })).rejects.toThrow(
      "not on the public web",
    );
    await expect(addFeed(db, "u", { url: "file:///etc/passwd" })).rejects.toThrow(
      "not a web address",
    );
    expect(await db.select().from(calendarSource)).toHaveLength(0);
  });
});

it("gives a sample mailbox a calendar once, and an invitation to answer", async () => {
  await ensureSample(db, "u");
  await Promise.all([ensureSample(db, "u"), ensureSample(db, "u")]);
  expect(await db.select().from(calendarSource)).toHaveLength(1);
  await readInvitations(db);
  const waiting = await waitingForAnswer(db, "u");
  expect(waiting.map((w) => w.title)).toEqual(["Workshop planning"]);
  const card = await invitation(db, "u", waiting[0]?.messageId ?? "");
  expect(card?.clashes.map((h) => h.title)).toEqual(["Design review"]);
});
