import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openEmbedded } from "../db";
import { mailbox, message, thread, tracking, user } from "../db/schema";
import { FakeGmail } from "../gmail/fake";
import { syncNext } from "../gmail/sync";
import { inWords, readReport } from "./bounce";
import { getNotices } from "./notices";
import { countSent, listSent } from "./sent";
import { getThread } from "./threads";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

describe("a failure report", () => {
  const fields = `Reporting-MTA: dns; googlemail.com
Arrival-Date: Mon, 28 Dec 2026 05:00:00 -0800 (PST)

Final-Recipient: rfc822; gone@x.example
Action: failed
Status: 5.1.1
Diagnostic-Code: smtp; 550-5.1.1 The email account that you tried to reach
 does not exist.

Final-Recipient: rfc822; Slow@x.example
Action: delayed
Status: 4.4.1

Final-Recipient: rfc822; fine@x.example
Action: delivered
Status: 2.0.0`;

  it("says who did not get it and why, for each person", () => {
    expect(readReport({ fields, text: "", named: "" })).toEqual([
      { address: "gone@x.example", state: "failed", reason: "This address does not exist" },
      {
        address: "slow@x.example",
        state: "delayed",
        reason: "Their mail server does not answer yet. It is being tried again",
      },
    ]);
  });
  it("uses Gmail's own header when there is nothing better, but not for a delay", () => {
    const text =
      "Your message wasn't delivered to a@x.example because the address couldn't be found";
    expect(readReport({ fields: "", text, named: "a@x.example, b@x.example" })).toHaveLength(2);
    const slow = "There was a temporary problem. Gmail will retry for 46 more hours.";
    expect(readReport({ fields: "", text: slow, named: "a@x.example" })).toEqual([]);
  });
  it("puts the numbers and texts of servers into words", () => {
    expect(inWords("5.2.2", "")).toBe("Their mailbox is full");
    expect(inWords("5.7.26", "")).toContain("possibly as spam");
    expect(inWords("", "552 message size exceeds limit")).toBe("The email was too large for them");
    expect(inWords("5.0.0", "550 user unknown")).toBe("This address does not exist");
    expect(inWords("5.0.0", "what")).toBe("Their mail server refused it");
  });
});

let gmail: FakeGmail;
const sync = async () => {
  await db.update(mailbox).set({ nextSyncAt: null });
  await syncNext(db, () => gmail.client());
};
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  gmail = new FakeGmail();
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  await db.insert(mailbox).values({
    id: "box",
    userId: "sam",
    provider: "gmail",
    address: "sam@gmail.example",
    name: "Sam",
    historyId: gmail.historyId,
    syncState: "ready",
  });
});
const send = (id: string, to: string, extra = {}) =>
  gmail.deliver({
    id,
    threadId: `t${id}`,
    from: "Sam <sam@gmail.example>",
    to,
    labels: ["SENT"],
    ...extra,
  });
const report = (id: string, address: string, action = "failed", status = "5.1.1", extra = {}) =>
  gmail.deliver({
    threadId: `t${id}`,
    from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    subject: "Delivery Status Notification (Failure)",
    headers: { "In-Reply-To": `<${id}@x.example>` },
    payload: {
      mimeType: "multipart/report",
      headers: [
        {
          name: "Content-Type",
          value: 'multipart/report; boundary="x"; report-type=delivery-status',
        },
      ],
      parts: [
        {
          mimeType: "text/plain",
          body: { data: Buffer.from("Address not found").toString("base64url") },
        },
        {
          mimeType: "message/delivery-status",
          parts: [
            {
              mimeType: "text/plain",
              headers: [{ name: "Reporting-MTA", value: "dns; googlemail.com" }],
            },
            {
              mimeType: "text/plain",
              headers: [
                { name: "Final-Recipient", value: `rfc822; ${address}` },
                { name: "Action", value: action },
                { name: "Status", value: status },
              ],
            },
          ],
        },
      ],
    },
    ...extra,
  });
const states = async (filter?: "failed" | "answered" | "unopened" | "opened", now?: Date) =>
  Object.fromEntries(
    (await listSent(db, "sam", { filter, now })).mails.map((m) => [m.subject, m.state]),
  );

describe("what happened to sent mail", () => {
  it("shows a failure on the email, and tells the person once", async () => {
    send("a", "Gone <gone@x.example>", { subject: "Hello" });
    await sync();
    report("a", "gone@x.example");
    await sync();
    expect(await states()).toEqual({ Hello: "failed" });
    const [row] = await db.select().from(thread);
    const found = await getThread(db, "sam", row?.id ?? "");
    expect(found?.messages[0]?.delivery).toMatchObject([
      { address: "gone@x.example", state: "failed", reason: "This address does not exist" },
    ]);
    const { notices } = await getNotices(db, "sam");
    expect(notices.map((n) => n.text)).toEqual([
      "Not delivered to gone@x.example: this address does not exist",
    ]);
    expect(await countSent(db, "sam")).toMatchObject({ sent: 1, failed: 1 });
    expect((await listSent(db, "eve")).mails).toEqual([]);
  });

  it("finds the email when the report comes in another conversation", async () => {
    send("b", "Gone <gone@x.example>", { subject: "Offer" });
    await sync();
    report("b", "gone@x.example", "failed", "5.2.2", { threadId: "elsewhere" });
    await sync();
    expect(await states()).toEqual({ Offer: "failed" });
  });

  it("does not believe a report about someone the email never went to", async () => {
    send("c", "Maya <maya@x.example>", { subject: "Plan" });
    await sync();
    report("c", "other@x.example", "failed", "5.1.1", { threadId: "elsewhere" });
    await sync();
    expect(await states()).not.toEqual({ Plan: "failed" });
  });

  it("knows a delay from a failure, also when they come in the wrong order", async () => {
    send("d", "Slow <slow@x.example>", { subject: "Late" });
    await sync();
    report("d", "slow@x.example", "delayed", "4.4.1");
    await sync();
    expect(await states()).toEqual({ Late: "delayed" });
    expect((await getNotices(db, "sam")).notices).toEqual([]);
    report("d", "slow@x.example");
    report("d", "slow@x.example", "delayed", "4.4.1");
    await sync();
    expect(await states()).toEqual({ Late: "failed" });
  });

  it("goes from sent to delivered, opened and answered, and can be filtered", async () => {
    for (const id of ["new", "old", "seen", "back"])
      send(id, "Maya <maya@x.example>", { subject: id });
    await sync();
    gmail.deliver({ threadId: "tback", from: "Maya <maya@x.example>", subject: "back" });
    gmail.deliver({
      threadId: "told",
      from: "Maya <maya@x.example>",
      subject: "old",
      headers: { "Auto-Submitted": "auto-replied" },
    });
    await sync();
    const rows = await db.select().from(message).where(eq(message.outgoing, true));
    const id = (subject: string) => rows.find((m) => m.subject === subject)?.id ?? "";
    await db.insert(tracking).values([
      { token: "1", mailboxId: "box", messageId: id("seen"), opens: 2, lastOpenedAt: new Date() },
      { token: "2", mailboxId: "box", messageId: id("old") },
    ]);
    const now = new Date(Date.now() + 10 * 60_000);
    // An automatic reply is no answer.
    expect(await states(undefined, now)).toEqual({
      new: "delivered",
      old: "delivered",
      seen: "opened",
      back: "answered",
    });
    expect(await states()).toMatchObject({ new: "sent" });
    expect(await states("answered")).toEqual({ back: "answered" });
    expect(await states("opened")).toEqual({ seen: "opened" });
    // Only mail that could have told counts as not opened.
    expect(Object.keys(await states("unopened"))).toEqual(["old"]);
  });
});
