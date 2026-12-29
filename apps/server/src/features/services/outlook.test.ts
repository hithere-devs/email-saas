import { asc, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OUTLOOK_SCOPE } from "../../auth";
import { openEmbedded } from "../../db";
import { account, mailbox, mailPlace, message, thread, user } from "../../db/schema";
import { updateMailbox } from "../../mail/access";
import { queueDraft, saveDraft, sendDue } from "../../mail/outbox";
import { getThread, updateThreads } from "../../mail/threads";
import { updateFeature } from "../settings";
import { connectOutlook } from "./connect";
import { FakeGraph } from "./fake-graph";
import { GraphClient } from "./graph";
import { otherService, syncOthers, useGraph } from "./service";

const handle = openEmbedded();
const { db } = handle;
let outlook: FakeGraph;
let id: string;

beforeAll(() => handle.migrate());
afterAll(async () => {
  useGraph(null);
  await handle.close();
});
beforeEach(async () => {
  await db.delete(user);
  await db.insert(user).values({ id: "u", name: "Sam", email: "sam@x.example" });
  await db.insert(account).values({
    id: "a",
    accountId: "ms",
    providerId: "microsoft",
    userId: "u",
    scope: `openid email ${OUTLOOK_SCOPE.split("/").at(-1)}`,
  });
  await updateFeature(db, "u", "services", { on: true });
  outlook = new FakeGraph();
  const client = outlook.client();
  useGraph(() => client);
});

const connect = async () => {
  ({ id } = await connectOutlook(db, "u"));
};
const sync = async () => {
  await db.update(mailbox).set({ nextSyncAt: null });
  for (let i = 0; i < 20; i++) {
    await syncOthers(db);
    const [box] = await db.select().from(mailbox);
    if (box?.syncState !== "importing" || box.syncFailures) break;
  }
};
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
const send = async (draft: Partial<Parameters<typeof saveDraft>[2]> = {}) => {
  const draftId = crypto.randomUUID();
  await saveDraft(db, "u", {
    id: draftId,
    mailboxId: id,
    to: [{ name: "Maya", address: "maya@x.example" }],
    cc: [],
    bcc: [],
    subject: "News",
    html: "<p>Hi</p>",
    track: false,
    ...draft,
  });
  await queueDraft(db, "u", draftId, new Date(0));
  await sendDue(db, (box) => ({ send: async (m) => (await otherService(db, box)).send(m) }));
};

describe("Outlook", () => {
  it("brings in every folder with its state, newest first, knows junk, and leaves drafts alone", async () => {
    for (let i = 0; i < 5; i++) outlook.deliver({ subject: `New ${i}` });
    outlook.deliver({ subject: "Seen", read: true, flagged: true });
    outlook.deliver({ subject: "Filed", read: true, folder: "f-acme" });
    outlook.deliver({ subject: "Gone", read: true, folder: "f-trash" });
    outlook.deliver({ subject: "Junk", folder: "f-junk" });
    outlook.deliver({ subject: "Draft", folder: "f-drafts" });
    outlook.deliver({ subject: "Too old", daysAgo: 200 });
    await connect();
    await sync();
    const all = await threads();
    expect(all).toHaveLength(9);
    expect(await one("Junk")).toMatchObject({ status: "spam", unread: false });
    expect(await one("New 0")).toMatchObject({ status: "inbox", unread: true });
    expect(await one("Seen")).toMatchObject({ status: "inbox", unread: false, starred: true });
    expect(await one("Filed")).toMatchObject({ status: "done" });
    expect(await one("Gone")).toMatchObject({ status: "trash" });
    expect(await db.select().from(mailbox)).toMatchObject([
      { address: "sam@outlook.example", provider: "outlook", syncState: "ready", accountId: "a" },
    ]);
  });

  it("finds mail from before, and moves spam in and out of the junk folder", async () => {
    outlook.deliver({ id: "old", subject: "The lease", daysAgo: 900, folder: "f-acme" });
    const a = outlook.deliver({ subject: "A" });
    const junk = outlook.deliver({ subject: "Not junk", folder: "f-junk" });
    await connect();
    await sync();
    expect((await threads()).map((t) => t.subject).sort()).toEqual(["A", "Not junk"]);
    const [box] = await db.select().from(mailbox);
    if (!box) throw new Error("no mailbox");
    const service = await otherService(db, box);
    await service.find(db, box, { text: "lease" }, 5);
    expect(await one("The lease")).toMatchObject({ status: "done" });
    expect((await service.read("old"))?.subject).toBe("The lease");
    // Looking again changes nothing about mail that was found this way.
    await sync();
    expect(await one("The lease")).toMatchObject({ status: "done" });
    await updateThreads(db, "u", [(await one("A")).id], { status: "spam" });
    await updateThreads(db, "u", [(await one("Not junk")).id], { status: "inbox" });
    await sync();
    expect(outlook.in("f-junk")).toEqual([a]);
    expect(outlook.in("f-inbox")).toEqual([junk]);
    await later();
    await sync();
    expect((await one("A")).status).toBe("spam");
    expect((await one("Not junk")).status).toBe("inbox");
  });

  it("carries out changes there, and does not take them for news", async () => {
    const a = outlook.deliver({ subject: "A" });
    await connect();
    await sync();
    const { id: thread } = await one("A");
    await updateThreads(db, "u", [thread], { status: "done", starred: true });
    await sync();
    expect(outlook.mails.get(a)).toMatchObject({
      isRead: true,
      flag: { flagStatus: "flagged" },
      parentFolderId: "f-inbox",
    });
    await updateThreads(db, "u", [thread], { status: "inbox" });
    await updateMailbox(db, "u", id, { archiveOnDone: true });
    await updateThreads(db, "u", [thread], { status: "done" });
    await sync();
    expect(outlook.in("f-archive")).toEqual([a]);
    await updateThreads(db, "u", [thread], { status: "trash" });
    await sync();
    expect(outlook.in("f-trash")).toEqual([a]);
    await updateThreads(db, "u", [thread], { status: "inbox" });
    await sync();
    expect(outlook.in("f-inbox")).toEqual([a]);
    await later();
    await sync();
    expect(await one("A")).toMatchObject({ id: thread, status: "inbox", starred: true });
  });

  it("follows moves and deletions, and never mistakes one for the other", async () => {
    const filed = outlook.deliver({ subject: "File" });
    const erased = outlook.deliver({ subject: "Erase" });
    const hidden = outlook.deliver({ subject: "Hide" });
    const read = outlook.deliver({ subject: "Read" });
    await connect();
    await sync();
    outlook.move(filed, "f-archive");
    outlook.erase(erased);
    // Somewhere that does not come in: it is still there, so it is filed.
    outlook.folders.push({ id: "f-secret", displayName: "Outbox" });
    outlook.move(hidden, "f-secret");
    outlook.change(read, { isRead: true });
    await sync();
    expect(await one("File")).toMatchObject({ status: "done" });
    expect(await one("Read")).toMatchObject({ unread: false });
    expect(await threads()).toHaveLength(4);
    await later();
    await sync();
    expect((await threads()).map((t) => [t.subject, t.status]).sort()).toEqual([
      ["File", "done"],
      ["Hide", "done"],
      ["Read", "inbox"],
    ]);
  });

  it("starts over when Outlook forgot the bookmark, without losing anything", async () => {
    const kept = outlook.deliver({ subject: "Kept" });
    const erased = outlook.deliver({ subject: "Erased" });
    await connect();
    await sync();
    const before = await one("Kept");
    await updateThreads(db, "u", [before.id], { lane: "read" });
    outlook.erase(erased);
    outlook.deliver({ subject: "New" });
    outlook.oldest = 1000;
    await sync();
    outlook.oldest = 0;
    await later();
    await sync();
    expect((await threads()).map((t) => t.subject).sort()).toEqual(["Kept", "New"]);
    expect((await one("Kept")).id).toBe(before.id);
    expect(outlook.count(`GET me/messages/${kept}`)).toBe(1);
  });

  it("answers inside the conversation and recognizes its own mail", async () => {
    outlook.deliver({ subject: "Lunch?", html: "<p>Can you come?</p>", conversation: "c1" });
    await connect();
    await sync();
    await send({ threadId: (await one("Lunch?")).id, subject: "Re: Lunch?" });
    const [sent] = outlook.in("f-sent").map((mailId) => outlook.mails.get(mailId));
    expect(sent).toMatchObject({
      conversationId: "c1",
      subject: "Re: Lunch?",
      body: { content: "<p>Hi</p>" },
      toRecipients: [{ emailAddress: { address: "maya@x.example", name: "Maya" } }],
      sent: [{ name: "In-Reply-To" }],
    });
    await sync();
    expect(await threads()).toHaveLength(1);
    expect(await one("Lunch?")).toMatchObject({ messageCount: 2 });
    const [own] = await db.select().from(message).where(eq(message.outgoing, true));
    expect(own).toMatchObject({ externalId: sent?.id, rfcId: sent?.internetMessageId });
  });

  it("sends large files in pieces, without the token, and cleans up when that fails", async () => {
    const client = outlook.client();
    const draft = outlook.deliver({ folder: "f-drafts" });
    await client.attach(draft, {
      name: "big.zip",
      mimeType: "application/zip",
      data: Buffer.alloc(9 * 1024 * 1024),
    });
    expect(outlook.uploaded.map((u) => u.size)).toEqual([3_932_160, 3_932_160, 1_572_864]);
    expect(outlook.uploaded.some((u) => u.token)).toBe(false);
    expect(outlook.uploaded.at(-1)?.range).toBe("bytes 7864320-9437183/9437184");

    await connect();
    await sync();
    const drafts = outlook.in("f-drafts").length;
    outlook.before = (request) =>
      request.endsWith("/send")
        ? Response.json({ error: { code: "ErrorMessageSizeExceeded" } }, { status: 400 })
        : undefined;
    await send();
    const failed = await db.query.outgoing.findFirst?.();
    expect(failed?.error).toBe("This message is too large for Outlook.");
    // It may have left, so the draft stays there. Nothing was sent twice.
    expect(outlook.count("/send")).toBe(1);
    expect(outlook.in("f-drafts").length).toBe(drafts + 1);
  });

  it("slows down when asked, and signs in again only when it has to", async () => {
    let refused = 2;
    outlook.before = () =>
      refused-- > 0
        ? Response.json(
            { error: { code: "TooManyRequests" } },
            {
              status: 429,
              headers: { "Retry-After": "5" },
            },
          )
        : undefined;
    outlook.deliver({ subject: "A" });
    await connect();
    await sync();
    expect(await threads()).toHaveLength(1);

    outlook.before = () => new Response("{}", { status: 401 });
    await sync();
    const [box] = await db.select().from(mailbox);
    expect(box?.syncState).toBe("reconnect");
    outlook.before = () => undefined;
    await connect();
    await sync();
    expect(await db.select().from(mailbox)).toMatchObject([
      { syncState: "ready", syncFailures: 0 },
    ]);
  });

  it("never sends the token to another address", async () => {
    const asked: string[] = [];
    const client = new GraphClient({
      token: async () => "token",
      fetch: (async (input: string | URL | Request) => {
        asked.push(String(input));
        return Response.json({ value: [] });
      }) as typeof fetch,
    });
    await expect(client.changes("f", new Date(), "https://evil.example/v1.0/me/x")).rejects.toThrow(
      /not its own/,
    );
    expect(asked).toEqual([]);
  });

  it("shows files, pictures and failure reports", async () => {
    outlook.deliver({
      subject: "Files",
      html: '<img src="cid:logo"><p>See this</p>',
      files: [
        { name: "report.pdf", data: "pdf bytes" },
        { name: "logo.png", data: "png", contentId: "logo" },
      ],
    });
    outlook.deliver({
      id: "out",
      subject: "Offer",
      from: "sam@outlook.example",
      to: ["gone@x.example"],
      folder: "f-sent",
      read: true,
      daysAgo: 1,
    });
    outlook.deliver({
      subject: "Undeliverable: Offer",
      from: "postmaster@outlook.example",
      headers: { "Content-Type": 'multipart/report; report-type=delivery-status; boundary="r"' },
      raw: 'Content-Type: multipart/report; report-type=delivery-status; boundary="r"\r\n\r\n--r\r\nContent-Type: text/plain\r\n\r\nSorry\r\n--r\r\nContent-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; x\r\n\r\nFinal-Recipient: rfc822; gone@x.example\r\nAction: failed\r\nStatus: 5.1.10\r\nDiagnostic-Code: smtp; 550 5.1.10 user unknown\r\n--r\r\nContent-Type: message/rfc822\r\n\r\nMessage-ID: <out@x.example>\r\nSubject: Offer\r\n\r\nHi\r\n--r--\r\n',
    });
    await connect();
    await sync();
    const files = await getThread(db, "u", (await one("Files")).id);
    expect(files?.messages[0]?.attachments).toMatchObject([
      { name: "report.pdf", downloadable: true },
    ]);
    expect(files?.messages[0]?.html).toMatch(/src="\/api\/attachments\//);
    const [box] = await db.select().from(mailbox);
    const service = await otherService(db, box as typeof mailbox.$inferSelect);
    const mailId = [...outlook.mails.values()].find((m) => m.subject === "Files")?.id ?? "";
    expect((await service.file(mailId, `${mailId}-file0`))?.toString()).toBe("pdf bytes");
    const offer = await getThread(db, "u", (await one("Offer")).id);
    expect(offer?.messages[0]?.delivery).toMatchObject([
      { address: "gone@x.example", state: "failed", reason: "This address does not exist" },
    ]);
  });

  it("refuses to add one while that is turned off, or an account without mail access", async () => {
    await updateFeature(db, "u", "services", { settings: { outlook: false } });
    await expect(connect()).rejects.toThrow(/turned off/);
    await updateFeature(db, "u", "services", { settings: { outlook: true } });
    await db.update(account).set({ scope: "openid email" });
    await expect(connect()).rejects.toThrow(/didn't give access/);
    vi.restoreAllMocks();
  });
});
