import { asc, eq, isNotNull } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, {
    MAIL_TEST_HOST: "localhost",
    BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
  });
});

import { openEmbedded } from "../../db";
import {
  attachment,
  mailbox,
  mailConnection,
  mailFolder,
  mailPlace,
  message,
  thread,
  user,
} from "../../db/schema";
import { updateMailbox } from "../../mail/access";
import { queueDraft, saveDraft, sendDue } from "../../mail/outbox";
import { getThread, listThreads, updateThreads } from "../../mail/threads";
import { updateFeature } from "../settings";
import { connectImap } from "./connect";
import { FakeMail, modern, old } from "./fake-mail";
import { closeLine } from "./lines";
import { otherService, syncOthers } from "./service";

const handle = openEmbedded();
const { db } = handle;
let mail: FakeMail;
let id: string;

beforeAll(() => handle.migrate());
afterAll(() => handle.close());
beforeEach(async () => {
  await db.delete(user);
  await db.insert(user).values({ id: "u", name: "Sam", email: "sam@x.example" });
  await updateFeature(db, "u", "services", { on: true, settings: { live: false } });
});
afterEach(async () => {
  if (id) closeLine(id);
  await mail?.stop();
});

const connect = async (more: { password?: string } = {}) => {
  ({ id } = await connectImap(db, "u", {
    address: "Sam@mail.example",
    password: mail.password,
    service: "Example Mail",
    login: "sam@mail.example",
    servers: mail.servers,
    savesSent: false,
    ...more,
  }));
};
/** Runs until everything is in, like the background work does. */
const sync = async () => {
  await db.update(mailbox).set({ nextSyncAt: null });
  // Folders beside the main ones are looked at less often.
  for (let i = 0; i < 20; i++) {
    await syncOthers(db);
    const [box] = await db.select().from(mailbox);
    if (box?.syncState !== "importing" || box.syncFailures) break;
  }
};
/** As if the wait for mail that left a folder were over. */
const later = () =>
  db
    .update(mailPlace)
    .set({ goneAt: new Date(Date.now() - 10 * 60_000) })
    .where(isNotNull(mailPlace.goneAt));
const threads = () => db.select().from(thread).orderBy(asc(thread.lastMessageAt));
const one = async (subject: string) => {
  const found = (await threads()).find((t) => t.subject === subject);
  if (!found) throw new Error(`No conversation called ${subject}`);
  return found;
};

describe.each([
  ["a current server", modern],
  ["a server with few features", old],
])("%s", (_name, plugins) => {
  beforeEach(async () => {
    mail = await FakeMail.start(plugins);
  });

  it("brings in what is there, with its state, knows junk, and leaves drafts alone", async () => {
    mail.deliver({ subject: "New" });
    mail.deliver({ subject: "Seen", flags: ["\\Seen", "\\Flagged"] });
    mail.deliver({ subject: "Filed", flags: ["\\Seen"] }, "Archive");
    mail.deliver({ subject: "Project", flags: ["\\Seen"] }, "Projects");
    mail.deliver({ subject: "Thrown away", flags: ["\\Seen"] }, "Trash");
    mail.deliver(
      { subject: "Mine", from: "Sam <sam@mail.example>", to: "maya@x.example", flags: ["\\Seen"] },
      "Sent",
    );
    mail.deliver({ subject: "Junk" }, "Junk");
    mail.deliver({ subject: "Draft" }, "Drafts");
    mail.deliver({ subject: "Too old", daysAgo: 200 });
    await connect();
    await sync();
    const all = await threads();
    expect(
      Object.fromEntries(all.map((t) => [t.subject, [t.status, t.unread, t.starred]])),
    ).toEqual({
      New: ["inbox", true, false],
      Seen: ["inbox", false, true],
      Filed: ["done", false, false],
      Project: ["done", false, false],
      "Thrown away": ["trash", false, false],
      Mine: ["done", false, false],
      Junk: ["spam", false, false],
    });
    const [box] = await db.select().from(mailbox);
    expect(box).toMatchObject({
      syncState: "ready",
      label: "sam",
      provider: "imap",
      importedThreads: 7,
    });
    const [own] = await db.select().from(message).where(eq(message.subject, "Mine"));
    expect(own?.outgoing).toBe(true);
  });

  it("finds mail from before, and moves spam in and out of the junk folder", async () => {
    mail.deliver({ subject: "The lease", daysAgo: 900, flags: ["\\Seen"] }, "Archive");
    mail.deliver({ subject: "A" });
    mail.deliver({ subject: "Not junk" }, "Junk");
    await connect();
    await sync();
    expect((await threads()).map((t) => t.subject).sort()).toEqual(["A", "Not junk"]);
    const [box] = await db.select().from(mailbox);
    if (!box) throw new Error("no mailbox");
    const service = await otherService(db, box);
    await service.find(db, box, { text: "lease" }, 5);
    expect(await one("The lease")).toMatchObject({ status: "done" });
    const [kept] = await db.select().from(message).where(eq(message.subject, "The lease"));
    expect((await service.read(kept?.externalId ?? ""))?.subject).toBe("The lease");
    await sync();
    expect(await one("The lease")).toMatchObject({ status: "done" });
    await updateThreads(db, "u", [(await one("A")).id], { status: "spam" });
    await updateThreads(db, "u", [(await one("Not junk")).id], { status: "inbox" });
    await sync();
    expect(mail.list("Junk")).toHaveLength(1);
    expect(mail.list("INBOX")).toHaveLength(1);
    await later();
    await sync();
    expect((await one("A")).status).toBe("spam");
    expect((await one("Not junk")).status).toBe("inbox");
  });

  it("keeps a conversation together although the newest part comes in first", async () => {
    const first = mail.deliver({ subject: "Plan", daysAgo: 3 });
    const second = mail.deliver(
      {
        subject: "Re: Plan",
        from: "Sam <sam@mail.example>",
        to: "maya@x.example",
        daysAgo: 2,
        headers: { "In-Reply-To": first.id as string, References: first.id as string },
      },
      "Sent",
    );
    // Some mail apps only name the message before.
    mail.deliver({
      subject: "Re: Plan",
      daysAgo: 1,
      headers: { "In-Reply-To": second.id as string },
    });
    mail.deliver({ subject: "Other" });
    await connect();
    await sync();
    const plan = await one("Plan");
    expect(plan).toMatchObject({ messageCount: 3, hasOutgoing: true });
    expect(await threads()).toHaveLength(2);
  });

  it("puts what is done here into effect there, and can take it back", async () => {
    mail.deliver({ subject: "A", daysAgo: 1 });
    mail.deliver({ subject: "B" });
    await connect();
    await sync();
    const a = await one("A");
    // Usually done mail stays in the inbox, marked read.
    await updateThreads(db, "u", [a.id], { status: "done", starred: true });
    await sync();
    expect(mail.list("INBOX")).toMatchObject([
      { seen: true, starred: true },
      { seen: false, starred: false },
    ]);
    // With archiving on, it goes to the archive.
    await updateMailbox(db, "u", id, { archiveOnDone: true });
    const b = await one("B");
    await updateThreads(db, "u", [b.id], { status: "done" });
    await sync();
    expect(mail.list("INBOX")).toHaveLength(1);
    expect(mail.list("Archive")).toMatchObject([{ seen: true }]);
    await updateThreads(db, "u", [b.id], { status: "inbox" });
    await sync();
    expect(mail.list("INBOX")).toHaveLength(2);
    await updateThreads(db, "u", [b.id], { status: "trash" });
    await sync();
    expect(mail.list("Trash")).toHaveLength(1);
    // None of that is news when it is seen there again.
    await sync();
    await later();
    await sync();
    expect((await threads()).map((t) => [t.subject, t.status])).toEqual([
      ["A", "done"],
      ["B", "trash"],
    ]);
  });

  it("follows what happens in another mail app", async () => {
    for (const subject of ["Read", "Star", "File", "Delete"]) mail.deliver({ subject });
    await connect();
    await sync();
    await mail.elsewhere(async (client) => {
      await client.mailboxOpen("INBOX");
      await client.messageFlagsAdd("1", ["\\Seen"], { uid: true });
      await client.messageFlagsAdd("2", ["\\Flagged"], { uid: true });
      await client.messageMove("3", "Archive", { uid: true });
      await client.messageDelete("4", { uid: true });
    });
    mail.deliver({ subject: "Later" });
    await sync();
    expect(await one("Read")).toMatchObject({ unread: false });
    expect(await one("Star")).toMatchObject({ starred: true });
    expect(await one("File")).toMatchObject({ status: "done" });
    expect(await one("Later")).toMatchObject({ status: "inbox", unread: true });
    // It could still turn up in another folder.
    expect(await one("Delete")).toMatchObject({ status: "inbox" });
    await later();
    await sync();
    expect((await threads()).map((t) => t.subject)).not.toContain("Delete");
    expect(await threads()).toHaveLength(4);
  });

  it("recognizes everything after the server gave out new numbers", async () => {
    mail.deliver({ subject: "A" });
    mail.deliver({ subject: "B" });
    mail.deliver({ subject: "No ID", id: null });
    await connect();
    await sync();
    const before = (await threads()).map((t) => t.id).sort();
    await updateThreads(db, "u", [(await one("A")).id], { lane: "waiting" });
    closeLine(id);
    mail.renumber("INBOX");
    await sync();
    await later();
    await sync();
    expect((await threads()).map((t) => t.id).sort()).toEqual(before);
    expect(await db.select().from(mailPlace)).toHaveLength(3);
    // And the new numbers are the ones that are used.
    await updateThreads(db, "u", [(await one("B")).id], { starred: true });
    await sync();
    expect(mail.list("INBOX").filter((m) => m.starred)).toHaveLength(1);
  });
});

describe("mail over IMAP", () => {
  beforeEach(async () => {
    mail = await FakeMail.start();
  });

  it("reads other alphabets, files and pictures in the text", async () => {
    const file = Buffer.from("col;umn\r\n1;2");
    mail.deliver({
      subject: "=?UTF-8?B?UsOpc3Vtw6k=?=",
      headers: { "MIME-Version": "1.0", "Content-Type": 'multipart/mixed; boundary="b1"' },
      raw: [
        "",
        "--b1",
        'Content-Type: multipart/related; boundary="b2"',
        "",
        "--b2",
        "Content-Type: text/html; charset=iso-8859-1",
        "Content-Transfer-Encoding: quoted-printable",
        "",
        'Caf=E9 today? <img src=3D"cid:pic">',
        "--b2",
        "Content-Type: image/png; name=pic.png",
        "Content-ID: <pic>",
        "Content-Disposition: inline; filename=pic.png",
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from("picture").toString("base64"),
        "--b2--",
        "--b1",
        "Content-Type: text/csv; name=list.csv",
        "Content-Disposition: attachment; filename=list.csv",
        "Content-Transfer-Encoding: base64",
        "",
        file.toString("base64"),
        "--b1--",
        "",
      ].join("\r\n"),
    });
    await connect();
    await sync();
    const [found] = await threads();
    expect(found).toMatchObject({ subject: "Résumé", hasAttachments: true });
    const full = await getThread(db, "u", found?.id ?? "");
    expect(full?.messages[0]?.text).toContain("Café today?");
    expect(full?.messages[0]?.html).toMatch(/src="\/api\/attachments\//);
    expect(full?.messages[0]?.attachments).toMatchObject([
      { name: "list.csv", downloadable: true },
    ]);
    const [box] = await db.select().from(mailbox);
    const service = await otherService(db, box as typeof mailbox.$inferSelect);
    const [csv] = await db.select().from(attachment).where(eq(attachment.name, "list.csv"));
    const [kept] = await db.select().from(message);
    const bytes = await service.file(kept?.externalId ?? "", csv?.partId ?? "");
    expect(bytes?.equals(file)).toBe(true);
  });

  it("lists the files of very large mail without offering them", async () => {
    await updateFeature(db, "u", "services", { settings: { maxMessageMb: 1 } });
    mail.deliver({
      subject: "Big",
      headers: { "MIME-Version": "1.0", "Content-Type": 'multipart/mixed; boundary="b"' },
      raw: `\r\n--b\r\nContent-Type: text/plain\r\n\r\nSee the file\r\n--b\r\nContent-Type: application/zip; name=big.zip\r\nContent-Disposition: attachment; filename=big.zip\r\n\r\n${"x".repeat(1_200_000)}\r\n--b--\r\n`,
    });
    await connect();
    await sync();
    const full = await getThread(db, "u", (await one("Big")).id);
    expect(full?.messages[0]).toMatchObject({
      text: "See the file",
      attachments: [{ name: "big.zip", downloadable: false }],
    });
  });

  it("sends with the right threading, hides blind copies and keeps a copy", async () => {
    const asked = mail.deliver({
      subject: "Lunch?",
      text: "Can you come on Friday?",
      daysAgo: 1,
    });
    await connect();
    await sync();
    const lunch = await one("Lunch?");
    const draft = crypto.randomUUID();
    await saveDraft(db, "u", {
      id: draft,
      mailboxId: id,
      threadId: lunch.id,
      to: [{ name: "Maya", address: "maya@x.example" }],
      cc: [],
      bcc: [{ name: "", address: "secret@x.example" }],
      subject: "Re: Lunch?",
      html: "<p>Yes</p>",
      track: false,
    });
    await queueDraft(db, "u", draft, new Date(0));
    await sendDue(db, (box) => ({ send: async (m) => (await otherService(db, box)).send(m) }));
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({
      from: "sam@mail.example",
      to: ["maya@x.example", "secret@x.example"],
    });
    expect(mail.sent[0]?.raw).toContain(`In-Reply-To: ${asked.id}`);
    expect(mail.sent[0]?.raw).not.toContain("secret@x.example");
    // The copy in the Sent folder is recognized, so the reply is there once.
    expect(mail.list("Sent")).toHaveLength(1);
    expect(mail.list("Sent")[0]?.raw).toContain("secret@x.example");
    await sync();
    expect(await threads()).toHaveLength(1);
    expect(await one("Lunch?")).toMatchObject({ messageCount: 2 });
    // The answer to it finds its way too.
    const [sent] = await db.select().from(message).where(eq(message.outgoing, true));
    mail.deliver({ subject: "Re: Lunch?", headers: { "In-Reply-To": sent?.rfcId ?? "" } });
    await sync();
    expect(await one("Lunch?")).toMatchObject({ messageCount: 3, unread: true });
  });

  it("notes who was refused while the others got it", async () => {
    await connect();
    await sync();
    mail.refuse.add("gone@x.example");
    const draft = crypto.randomUUID();
    await saveDraft(db, "u", {
      id: draft,
      mailboxId: id,
      to: [
        { name: "", address: "maya@x.example" },
        { name: "", address: "gone@x.example" },
      ],
      cc: [],
      bcc: [],
      subject: "News",
      html: "<p>Hi</p>",
      track: false,
    });
    await queueDraft(db, "u", draft, new Date(0));
    await sendDue(db, (box) => ({ send: async (m) => (await otherService(db, box)).send(m) }));
    expect(mail.sent[0]?.to).toEqual(["maya@x.example"]);
    const [sent] = await db.select().from(message);
    expect(sent?.delivery).toMatchObject([
      { address: "gone@x.example", state: "failed", reason: "This address does not exist" },
    ]);
  });

  it("matches a failure report to the mail it is about", async () => {
    await connect();
    await sync();
    mail.deliver(
      {
        id: "<out@mail.example>",
        subject: "Offer",
        from: "sam@mail.example",
        to: "gone@x.example",
        daysAgo: 1,
        flags: ["\\Seen"],
      },
      "Sent",
    );
    mail.deliver({
      subject: "Undelivered Mail Returned to Sender",
      from: "MAILER-DAEMON@mail.example",
      headers: { "Content-Type": 'multipart/report; report-type=delivery-status; boundary="r"' },
      raw: [
        "",
        "--r",
        "Content-Type: text/plain",
        "",
        "It could not be delivered.",
        "--r",
        "Content-Type: message/delivery-status",
        "",
        "Reporting-MTA: dns; mail.example",
        "",
        "Final-Recipient: rfc822; gone@x.example",
        "Action: failed",
        "Status: 5.1.1",
        "--r",
        "Content-Type: message/rfc822",
        "",
        "Message-ID: <out@mail.example>",
        "Subject: Offer",
        "To: gone@x.example",
        "",
        "Hello",
        "--r--",
        "",
      ].join("\r\n"),
    });
    await sync();
    const offer = await getThread(db, "u", (await one("Offer")).id);
    expect(offer?.messages[0]?.delivery).toMatchObject([
      { address: "gone@x.example", state: "failed" },
    ]);
    expect(offer?.notice).toContain("Not delivered to gone@x.example");
  });

  it("treats copies in two folders as one message, like All Mail", async () => {
    const { id: rfcId } = mail.deliver({ subject: "Twice" });
    mail.deliver({ id: rfcId, subject: "Twice" }, "Archive");
    await connect();
    await sync();
    expect(await threads()).toMatchObject([{ subject: "Twice", messageCount: 1, status: "inbox" }]);
    // Filed in another app: only the copy in the archive is left.
    await mail.elsewhere(async (client) => {
      await client.mailboxOpen("INBOX");
      await client.messageDelete("1:*");
    });
    await sync();
    expect(await threads()).toMatchObject([{ messageCount: 1, status: "done" }]);
  });

  it("goes by the subject only for a reply that names nothing, from someone who is part of it", async () => {
    mail.deliver({ subject: "Contract terms", daysAgo: 2 });
    mail.deliver({ subject: "Re: Contract terms", daysAgo: 1 });
    mail.deliver({ subject: "Re: Contract terms", from: "eve@y.example" });
    mail.deliver({ subject: "Contract terms", daysAgo: 1 });
    await connect();
    await sync();
    expect((await threads()).map((t) => t.messageCount).sort()).toEqual([1, 1, 2]);
  });

  it("asks for the password again only after it was refused several times", async () => {
    await connect();
    await sync();
    closeLine(id);
    await db.update(mailConnection).set({ login: "someone@mail.example" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (let i = 0; i < 3; i++) {
      const [box] = await db.select().from(mailbox);
      expect(box?.syncState).toBe("ready");
      await db.update(mailbox).set({ nextSyncAt: null });
      await syncOthers(db);
    }
    const [box] = await db.select().from(mailbox);
    expect(box?.syncState).toBe("reconnect");
    const [connection] = await db.select().from(mailConnection);
    expect(connection?.problem).toBe("Example Mail refused the address or password.");
    // The right password brings everything back without a second import.
    mail.deliver({ subject: "Meanwhile" });
    await connect();
    await sync();
    expect(await db.select().from(mailbox)).toMatchObject([
      { syncState: "ready", syncFailures: 0 },
    ]);
    expect(await one("Meanwhile")).toMatchObject({ status: "inbox" });
    vi.restoreAllMocks();
  });

  it("explains what is wrong before anything is saved, and keeps the password locked away", async () => {
    await expect(connect({ password: "wrong" })).rejects.toThrow(/refused the address or password/);
    expect(await db.select().from(mailbox)).toEqual([]);
    await connect();
    const [saved] = await db.select().from(mailConnection);
    expect(JSON.stringify(saved)).not.toContain(mail.password);
  });

  it("pauses while the feature is off, and goes on afterwards", async () => {
    mail.deliver({ subject: "Before" });
    await connect();
    await sync();
    await updateFeature(db, "u", "services", { on: false });
    mail.deliver({ subject: "Meanwhile" });
    await db.update(mailbox).set({ nextSyncAt: null });
    expect(await syncOthers(db)).toBe(false);
    const [box] = await db.select().from(mailbox);
    await expect(otherService(db, box as typeof mailbox.$inferSelect)).rejects.toThrow(/paused/);
    expect((await listThreads(db, "u", { view: "read" })).threads).toHaveLength(1);
    await updateFeature(db, "u", "services", { on: true });
    await sync();
    expect(await one("Meanwhile")).toMatchObject({ status: "inbox" });
  });

  it("sends changes at once, however rarely it looks for new mail", async () => {
    await updateFeature(db, "u", "services", { settings: { every: 900 } });
    mail.deliver({ subject: "A" });
    await connect();
    await sync();
    expect(await syncOthers(db)).toBe(false);
    await updateThreads(db, "u", [(await one("A")).id], { starred: true });
    await db.update(mailbox).set({ syncedAt: new Date(Date.now() - 60_000) });
    expect(await syncOthers(db)).toBe(true);
    expect(mail.list("INBOX")[0]?.starred).toBe(true);
    // Mail thrown away here can stay where it is there, without being tried again and again.
    await db.update(mailConnection).set({ leaveTrash: true });
    await updateThreads(db, "u", [(await one("A")).id], { status: "trash" });
    await db.update(mailbox).set({ syncedAt: new Date(Date.now() - 60_000) });
    expect(await syncOthers(db)).toBe(false);
    expect(mail.list("INBOX")).toHaveLength(1);
  });

  it("is told at once when something arrives, over the open line", async () => {
    await updateFeature(db, "u", "services", { settings: { live: true } });
    await connect();
    await sync();
    const due = async () => (await db.select().from(mailbox))[0]?.nextSyncAt?.getTime() ?? 0;
    expect(await due()).toBeGreaterThan(Date.now() + 200_000);
    // The line rests a moment before it listens.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    mail.deliver({ subject: "Knock" });
    await vi.waitFor(async () => expect(await due()).toBeLessThan(Date.now() + 1000), 4000);
    await syncOthers(db);
    expect(await one("Knock")).toMatchObject({ unread: true });
  }, 15_000);

  it("lets go of a folder that is not wanted, and keeps its mail as filed", async () => {
    mail.deliver({ subject: "Project", flags: ["\\Seen"] }, "Projects");
    await connect();
    await sync();
    await db.update(mailConnection).set({ folders: "main", foldersAt: null });
    await sync();
    mail.deliver({ subject: "Not this one" }, "Projects");
    await later();
    await sync();
    expect((await threads()).map((t) => [t.subject, t.status])).toEqual([["Project", "done"]]);
    const [folder] = await db.select().from(mailFolder).where(eq(mailFolder.name, "Projects"));
    expect(folder?.watched).toBe(false);
  });
});
