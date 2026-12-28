import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openEmbedded } from "../../db";
import {
  agentTask,
  mailbox,
  message,
  preferences,
  pushDevice,
  pushTold,
  thread,
  tracking,
  trackingEvent,
  user,
} from "../../db/schema";
import { updateFeature } from "../settings";
import { isPushService, type Payload, serverKeys } from "./push";
import { phoneSettings } from "./settings";
import { isQuiet, tell } from "./tell";
import { watch } from "./watch";

const handle = openEmbedded();
const { db } = handle;
const sent: Payload[] = [];
let answer: "ok" | "gone" = "ok";
const send = async (_: unknown, payload: Payload) => {
  sent.push(payload);
  return answer;
};
const noon = new Date("2027-01-06T12:00:00Z");
const look = (now = noon, reading = true) => watch(db, { send, now, reading });

beforeAll(() => handle.migrate());
afterAll(() => handle.close());
beforeEach(async () => {
  sent.length = 0;
  answer = "ok";
  await db.delete(user);
  await db.insert(user).values({ id: "u", name: "U", email: "u@x.example" });
  await db.insert(preferences).values({ userId: "u", timeZone: "UTC" });
  await db
    .insert(mailbox)
    .values({ id: "box", userId: "u", provider: "sample", address: "u@x.example", name: "U" });
  await db.insert(pushDevice).values({
    userId: "u",
    endpoint: "https://fcm.googleapis.com/fcm/send/a",
    p256dh: "k",
    auth: "a",
    name: "Phone",
    createdAt: new Date("2027-01-01T00:00:00Z"),
  });
  await updateFeature(db, "u", "phone", { on: true });
});
const mail = async (id: string, more: Partial<typeof thread.$inferInsert> = {}) => {
  await db.insert(thread).values({
    id,
    mailboxId: "box",
    subject: `Subject ${id}`,
    snippet: "Some words",
    people: [{ name: "Maya", address: "maya@x.example" }],
    lastMessageAt: new Date(noon.getTime() - 60_000),
    unread: true,
    lane: "reply",
    ask: `Ask ${id}`,
    preparedAt: noon,
    ...more,
  });
};
const settings = (change: Record<string, unknown>) =>
  updateFeature(db, "u", "phone", { settings: change });

describe("news", () => {
  it("tells about mail that needs an answer, once", async () => {
    await mail("a");
    await mail("b", { lane: "read", ask: null });
    await look();
    await look();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      title: "Ask a",
      body: "Maya: Subject a",
      url: "/mail/reply/a",
      threadId: "a",
      badge: 1,
      actions: [{ action: "done" }, { action: "snooze" }],
    });
  });

  it("waits for the AI to have read it, and says nothing about mail from before", async () => {
    await mail("unread", { preparedAt: null, lastMessageAt: new Date() });
    await mail("old", { lastMessageAt: new Date("2026-12-31T00:00:00Z") });
    await look(new Date());
    expect(sent).toHaveLength(0);
  });

  it("puts many at once into one", async () => {
    for (const id of ["a", "b", "c", "d"]) await mail(id);
    await look();
    expect(sent.map((s) => s.title)).toEqual(["4 new emails"]);
  });

  it("sends nothing while it is off, for a muted mailbox, or for a kind that is off", async () => {
    await mail("a");
    await updateFeature(db, "u", "phone", { on: false });
    await look();
    await updateFeature(db, "u", "phone", { on: true, settings: { muted: ["box"] } });
    await look();
    expect(sent).toHaveLength(0);
    await mail("b");
    await settings({ muted: [], mail: "off" });
    await look();
    expect(sent).toHaveLength(0);
  });

  it("includes people the person wrote to before, when asked to", async () => {
    await mail("a", { lane: "read", ask: null });
    await mail("b", {
      lane: "read",
      ask: null,
      people: [{ name: "New", address: "new@x.example" }],
    });
    await db.insert(message).values({
      threadId: "a",
      subject: "s",
      from: { name: "U", address: "u@x.example" },
      to: [{ name: "Maya", address: "maya@x.example" }],
      sentAt: noon,
      outgoing: true,
      html: "",
      text: "",
    });
    await settings({ mail: "known" });
    await look();
    expect(sent.map((s) => s.title)).toEqual(["Subject a"]);
  });

  it("tells about the first open only, or about each one", async () => {
    await mail("a", { unread: false });
    await db.insert(message).values({
      id: "m",
      threadId: "a",
      subject: "Offer",
      from: { name: "U", address: "u@x.example" },
      to: [{ name: "Maya", address: "maya@x.example" }],
      sentAt: noon,
      outgoing: true,
      html: "",
      text: "",
    });
    await db.insert(tracking).values({ token: "t", mailboxId: "box", messageId: "m" });
    const open = () => db.insert(trackingEvent).values({ token: "t", kind: "open", at: noon });
    await open();
    await look();
    await open();
    await look();
    expect(sent.map((s) => s.title)).toEqual(["Maya opened your email"]);
    await settings({ opened: "all" });
    await open();
    await look();
    expect(sent.length).toBeGreaterThan(1);
  });

  it("says when a task needs an answer", async () => {
    await db
      .insert(agentTask)
      .values({ id: "t", userId: "u", title: "Write to 100", status: "asking", updatedAt: noon });
    await look();
    expect(sent[0]).toMatchObject({
      title: "Needs you: Write to 100",
      url: "/mail/tasks?task=t",
    });
  });

  it("shows as little on the screen as the person wants", async () => {
    await mail("a");
    await settings({ show: "sender" });
    await look();
    await mail("b");
    await settings({ show: "nothing" });
    await look();
    expect(sent.map((s) => [s.title, s.body])).toEqual([
      ["Maya", "New mail"],
      ["New mail", "Open the app to see it"],
    ]);
  });

  it("forgets a device that no longer wants anything", async () => {
    answer = "gone";
    await mail("a");
    await look();
    expect(await db.select().from(pushDevice)).toHaveLength(0);
  });

  it("gives the day in one line at the chosen hour", async () => {
    await mail("a", { unread: false, dueAt: noon });
    await db.insert(message).values({
      threadId: "a",
      subject: "s",
      from: { name: "Maya", address: "maya@x.example" },
      to: [{ name: "U", address: "u@x.example" }],
      sentAt: noon,
      html: "",
      text: "",
    });
    await settings({ overview: true, overviewAt: 12 });
    await look();
    await look();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "1 thing needs you today", body: "1 due today" });
  });
});

describe("quiet hours", () => {
  const s = phoneSettings.parse({ quiet: true, quietFrom: 22, quietTo: 7 });
  it("follow the person's own clock, also over midnight", () => {
    expect(isQuiet(s, "UTC", new Date("2027-01-06T23:30:00Z"))).toBe(true);
    expect(isQuiet(s, "UTC", new Date("2027-01-06T06:59:00Z"))).toBe(true);
    expect(isQuiet(s, "UTC", new Date("2027-01-06T07:00:00Z"))).toBe(false);
    expect(isQuiet(s, "Asia/Kolkata", new Date("2027-01-06T17:00:00Z"))).toBe(true);
    const weekends = phoneSettings.parse({ quietWeekends: true });
    expect(isQuiet(weekends, "UTC", new Date("2027-01-09T12:00:00Z"))).toBe(true);
    expect(isQuiet(weekends, "UTC", noon)).toBe(false);
  });

  it("hold news back and tell it together afterwards, except from chosen people", async () => {
    await settings({ quiet: true, quietFrom: 11, quietTo: 13, always: ["Boss@x.example"] });
    await mail("a");
    await mail("b");
    await mail("c", { people: [{ name: "Boss", address: "boss@x.example" }] });
    await look();
    expect(sent.map((x) => x.title)).toEqual(["Ask c"]);
    await look(new Date("2027-01-06T13:05:00Z"));
    expect(sent.at(-1)?.title).toBe("2 things while it was quiet");
    await look(new Date("2027-01-06T13:06:00Z"));
    expect(sent).toHaveLength(2);
    expect(await db.select().from(pushTold).where(eq(pushTold.userId, "u"))).toHaveLength(3);
  });
});

it("only ever calls the push services of browsers", () => {
  expect(isPushService("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
  expect(isPushService("https://web.push.apple.com/x")).toBe(true);
  expect(isPushService("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
  for (const url of [
    "http://fcm.googleapis.com/x",
    "https://fcm.googleapis.com.evil.example/x",
    "https://evilpush.apple.com.example/x",
    "https://169.254.169.254/latest",
    "https://user@fcm.googleapis.com:444/x",
  ])
    expect(isPushService(url), url).toBe(false);
});

it("keeps one pair of keys for good, and never the secret in plain", async () => {
  const [one, two] = await Promise.all([serverKeys(db), serverKeys(db)]);
  expect(one).toEqual(two);
  const [row] = await db.query.pushKey.findMany();
  expect(row?.privateKey).not.toBe(one.privateKey);
});

it("never throws at whoever wants to tell something", async () => {
  const broken = async () => {
    throw new Error("no");
  };
  await mail("a");
  await expect(
    tell(db, "u", { kind: "mail", title: "t", body: "b", url: "/" }, { send: broken, now: noon }),
  ).resolves.toBeUndefined();
});
