import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { appRouter } from "../../api/router";
import { openEmbedded } from "../../db";
import { mailbox, message, promise, pushDevice, thread, user } from "../../db/schema";
import { receiveMail } from "../../mail/receive";
import { fakeModel } from "../../test-model";
import { updateFeature } from "../settings";
import { listPromises } from "./list";
import { readNext, remind } from "./work";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const maya = { name: "Maya Chen", address: "maya@x.example" };
const sam = { name: "Sam", address: "sam@s.example" };
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  await db
    .insert(mailbox)
    .values({ id: "box", userId: "sam", provider: "sample", name: "Sam", address: sam.address });
  await updateFeature(db, "sam", "promises", { on: true });
});
const mail = (html: string, more = {}) =>
  receiveMail(db, "box", { subject: "Draft", from: maya, to: [sam], html, ...more });
const reply = async (threadId: string, text: string, sentAt = new Date()) => {
  await db.insert(message).values({
    threadId,
    subject: "Re: Draft",
    from: sam,
    to: [maya],
    sentAt,
    outgoing: true,
    html: text,
    text,
  });
  await db.update(thread).set({ lastMessageAt: sentAt }).where(eq(thread.id, threadId));
};
const said = (quote: string, what: string, more = {}) => ({
  quote,
  by: "other",
  name: "Maya",
  what,
  dueSaid: null,
  dueAt: null,
  ...more,
});
const answer = (promises: object[], done: number[] = []) => fakeModel([{ promises, done }]);

it("notes what was promised, by whom and until when, only when the words are there", async () => {
  await mail("<p>I'll send you the draft on Friday. Lovely weather!</p>");
  const { model } = answer([
    said("I'll send you the draft on Friday", "Send the draft", {
      dueSaid: "on Friday",
      dueAt: "2027-01-08",
    }),
    said("I will pay you a million", "Pay a million"),
  ]);
  expect(await readNext(db, model)).toBe(true);
  expect(await readNext(db, model)).toBe(false);
  const all = await listPromises(db, "sam");
  expect(all).toMatchObject([{ mine: false, name: "Maya Chen", what: "Send the draft" }]);
  expect(all[0]?.dueAt?.getUTCDay()).toBe(5);
  expect(await listPromises(db, "eve")).toEqual([]);
});

it("asks no model about mail that promises nothing, or that a program wrote", async () => {
  await mail("<p>Thanks, got it.</p>");
  await mail("<p>We will ship it tomorrow</p>", { automated: true });
  const { model, asked } = answer([]);
  while (await readNext(db, model));
  expect(asked).toEqual([]);
});

it("knows who promised it from who wrote the email, whatever the model says", async () => {
  const id = await mail("<p>Could you send the numbers?</p>", {
    sentAt: new Date(Date.now() - 60_000),
  });
  await reply(id, "Sure, I will send them tomorrow.");
  const { model } = answer([said("I will send them tomorrow", "Send the numbers")]);
  while (await readNext(db, model));
  expect(await listPromises(db, "sam")).toMatchObject([{ mine: true, name: "Maya Chen" }]);
  // Once kept, it closes by itself. What the person closed stays closed.
  await reply(id, "Here they are, I'll be around.", new Date(Date.now() + 1000));
  const later = answer([], [1]);
  await readNext(db, later.model, { now: new Date(Date.now() + 2000) });
  expect(later.asked[0]).toContain("Send the numbers");
  expect(await db.select().from(promise)).toMatchObject([{ state: "kept", closedBy: "model" }]);
});

it("does nothing while it is off, and lets only its owner change a promise", async () => {
  await updateFeature(db, "sam", "promises", { on: false });
  const id = await mail("<p>I'll send you the draft.</p>");
  expect(await readNext(db, answer([]).model)).toBe(false);
  const [row] = await db
    .insert(promise)
    .values({ threadId: id, mine: true, what: "Send it", saidAt: new Date() })
    .returning();
  const as = (who: string) => appRouter.createCaller({ db, user: { id: who } as never });
  await expect(as("eve").promises.change({ id: row?.id ?? "", state: "kept" })).rejects.toThrow(
    "no longer exists",
  );
  await as("sam").promises.change({ id: row?.id ?? "", state: "dropped" });
  expect(await db.select().from(promise)).toMatchObject([{ state: "dropped", closedBy: "person" }]);
});

it("reminds once, shortly before, and not at night", async () => {
  await updateFeature(db, "sam", "phone", { on: true });
  await db.insert(pushDevice).values({
    userId: "sam",
    name: "Phone",
    endpoint: "https://fcm.googleapis.com/x",
    p256dh: "x",
    auth: "x",
  } as typeof pushDevice.$inferInsert);
  const id = await mail("<p>Hi</p>");
  const now = new Date("2027-01-07T10:00Z");
  await db.insert(promise).values([
    { threadId: id, mine: true, what: "Soon", saidAt: now, dueAt: new Date("2027-01-08T17:00Z") },
    { threadId: id, mine: true, what: "Later", saidAt: now, dueAt: new Date("2027-01-20T17:00Z") },
    {
      threadId: id,
      mine: false,
      what: "Theirs",
      saidAt: now,
      dueAt: new Date("2027-01-08T17:00Z"),
    },
  ]);
  await remind(db, new Date("2027-01-07T03:00Z"));
  expect((await db.select().from(promise)).filter((p) => p.remindedAt)).toEqual([]);
  await remind(db, now);
  expect((await db.select().from(promise)).filter((p) => p.remindedAt).map((p) => p.what)).toEqual([
    "Soon",
  ]);
});
