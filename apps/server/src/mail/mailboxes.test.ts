import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { learnNext, prepareNext } from "../ai/autopilot";
import { openEmbedded } from "../db";
import { attachment, file, mailbox, outgoing, thread, user } from "../db/schema";
import { fakeModel } from "../test-model";
import { findMailbox, updateMailbox } from "./access";
import { applyRules, listActivity, listRules, saveRule } from "./autopilot-rules";
import { listContacts } from "./contacts";
import { MAX_FILES_BYTES, readFile, removeFile, removeLeftoverFiles, saveFile } from "./files";
import { getNotices, setNotice } from "./notices";
import { cancelQueued, listOutgoing, queueDraft, saveDraft, sendDue } from "./outbox";
import { updatePreferences } from "./preferences";
import type { OutgoingMail } from "./providers";
import { receiveMail } from "./receive";
import { searchMail } from "./search";
import { countThreads, getThread, listThreads, updateThreads } from "./threads";
import { answerThread, countUnprepared, getToday } from "./today";

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const DAY = 86_400_000;
const maya = { name: "Maya Chen", address: "maya@x.example" };
const box = (id: string, userId = "sam") => ({
  id,
  userId,
  provider: "sample" as const,
  name: "Sam",
  address: `${id}@s.example`,
  label: id,
  // The work mailbox was there first.
  createdAt: new Date(id === "work" ? 0 : DAY),
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  await db.insert(mailbox).values([box("work"), box("home"), box("eves", "eve")]);
});

const receive = (to: string, subject: string, html = "<p>Can you confirm?</p>") =>
  receiveMail(db, to, {
    subject,
    from: maya,
    to: [{ name: "Sam", address: `${to}@s.example` }],
    html,
  });
const read = async (id: string) =>
  (await db.select().from(thread).where(eq(thread.id, id)))[0] as typeof thread.$inferSelect;
const subjects = (list: { subject: string }[]) => list.map((t) => t.subject).sort();

describe("several mailboxes", () => {
  it("can be seen together or one at a time, everywhere", async () => {
    await receive("work", "Budget");
    await receive("home", "Lunch");
    await receive("eves", "Secret");
    const views = async (mailboxId?: string) => ({
      lane: subjects((await listThreads(db, "sam", { view: "reply", mailboxId })).threads),
      today: subjects((await getToday(db, "sam", { mailboxId })).decisions),
      search: subjects(await searchMail(db, "sam", "confirm", { mailboxId })),
      count: (await countThreads(db, "sam", mailboxId)).reply.total,
      unread: await countUnprepared(db, "sam", mailboxId),
    });
    const both = ["Budget", "Lunch"];
    expect(await views()).toEqual({
      lane: both,
      today: both,
      search: both,
      count: 2,
      unread: 2,
    });
    const work = ["Budget"];
    expect(await views("work")).toEqual({
      lane: work,
      today: work,
      search: work,
      count: 1,
      unread: 1,
    });
    // Someone else's mailbox shows nothing, even when its ID is known.
    expect(await views("eves")).toEqual({ lane: [], today: [], search: [], count: 0, unread: 0 });
  });

  it("can be left out of the combined view, but never all of them", async () => {
    await receive("work", "Budget");
    await receive("home", "Lunch");
    await updateMailbox(db, "sam", "home", { inCombined: false });
    const combined = async () =>
      subjects((await listThreads(db, "sam", { view: "reply" })).threads);
    expect(await combined()).toEqual(["Budget"]);
    expect(
      (await listThreads(db, "sam", { view: "reply", mailboxId: "home" })).threads,
    ).toHaveLength(1);
    await updateMailbox(db, "sam", "work", { inCombined: false });
    expect(await combined()).toEqual(["Budget", "Lunch"]);
  });

  it("answer from the address that got the mail", async () => {
    const id = await receive("home", "Lunch");
    await answerThread(db, "sam", { threadId: id, text: "Yes" });
    await db.update(outgoing).set({ sendAt: new Date(0) });
    const sent: OutgoingMail[] = [];
    await sendDue(db, () => ({ send: async (mail) => void sent.push(mail) }));
    expect(sent[0]).toMatchObject({ from: { address: "home@s.example" }, to: [maya] });
  });

  it("start new mail from the default one", async () => {
    expect((await findMailbox(db, "sam"))?.id).toBe("work");
    expect(await updatePreferences(db, "sam", { defaultMailboxId: "home" })).toBe(true);
    expect((await findMailbox(db, "sam"))?.id).toBe("home");
    expect(await updatePreferences(db, "sam", { defaultMailboxId: "eves" })).toBe(false);
    expect((await findMailbox(db, "sam"))?.id).toBe("home");
  });

  it("belong to one person", async () => {
    expect(await updateMailbox(db, "eve", "work", { label: "Mine" })).toBe(false);
    expect((await findMailbox(db, "sam", "work"))?.label).toBe("work");
    expect(await findMailbox(db, "sam", "eves")).toBeNull();
  });

  it("know their own people", async () => {
    await receive("work", "Budget");
    expect(await listContacts(db, "sam", "work")).toEqual([maya]);
    expect(await listContacts(db, "sam", "home")).toEqual([]);
  });
});

describe("autopilot in each mailbox", () => {
  const answer = {
    lane: "read",
    ask: null,
    summary: "x",
    dueSaid: null,
    dueAt: null,
    choices: [],
    rules: [],
  };

  it("uses only the style and facts of that mailbox", async () => {
    await updateMailbox(db, "sam", "work", { style: "Formal.", about: "Works at Acme." });
    await updateMailbox(db, "sam", "home", { style: "Silly.", about: "Two cats." });
    await receive("home", "Lunch");
    const { model, asked } = fakeModel([answer]);
    await prepareNext(db, model);
    expect(asked[0]).toContain("Silly.");
    expect(asked[0]).not.toMatch(/Formal|Acme/);
  });

  it("leaves out the name when a signature follows", async () => {
    await updateMailbox(db, "sam", "home", { signature: "Sam Rivera" });
    await receive("home", "Lunch");
    await receive("work", "Budget");
    const { model, asked } = fakeModel([answer]);
    while (await prepareNext(db, model));
    const about = (subject: string) => asked.find((a) => a.includes(subject)) ?? "";
    expect(about("Lunch")).toContain("their signature follows by itself");
    expect(about("Budget")).toContain("Sign off the way they do");
  });

  it("can be off in one and on in another, and Today does not wait for the one that is off", async () => {
    await updateMailbox(db, "sam", "home", { autopilotOn: false });
    await receive("home", "Lunch");
    await receive("work", "Budget");
    expect(subjects((await getToday(db, "sam", { reading: true })).decisions)).toEqual(["Lunch"]);
    const { model, asked } = fakeModel([answer]);
    while (await prepareNext(db, model));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Budget");
  });

  it("learns the style from that mailbox's own mail", async () => {
    const id = await receive("home", "Lunch");
    const message = {
      threadId: id,
      subject: "x",
      from: maya,
      to: [maya],
      html: "",
      outgoing: true,
    };
    const { message: table } = await import("../db/schema");
    await db
      .insert(table)
      .values(
        Array.from({ length: 5 }, () => ({ ...message, sentAt: new Date(), text: "Love, Sam" })),
      );
    expect(await learnNext(db, fakeModel(["You are warm."]).model)).toBe(true);
    expect((await findMailbox(db, "sam", "home"))?.style).toBe("You are warm.");
    expect((await findMailbox(db, "sam", "work"))?.style).toBe("");
  });

  it("keeps rules to the mailbox they are for", async () => {
    const rule = { text: "Star mail from Maya", fromAddress: maya.address };
    const action = { starred: true as const };
    await saveRule(db, "sam", { ...rule, action, applyTo: [], mailboxId: "home" });
    expect((await read(await receive("work", "Budget"))).starred).toBe(false);
    expect((await read(await receive("home", "Lunch"))).starred).toBe(true);
    expect(await listRules(db, "sam", "work")).toHaveLength(0);
    expect(await listActivity(db, "sam", "work")).toHaveLength(0);
    expect(await listActivity(db, "sam", "home")).toMatchObject([{ mailboxId: "home" }]);

    const work = await receive("work", "Again");
    await saveRule(db, "sam", { ...rule, action, applyTo: [work], mailboxId: "home" });
    expect((await read(work)).starred).toBe(false);
    await saveRule(db, "sam", { ...rule, action, applyTo: [] });
    expect((await read(await receive("work", "All"))).starred).toBe(true);
    await applyRules(db, work, []);
  });
});

describe("sending", () => {
  const draft = (extra = {}) => ({
    id: crypto.randomUUID(),
    mailboxId: "work",
    to: [maya],
    cc: [],
    bcc: [],
    subject: "Hello",
    html: "<p>Hi</p>",
    track: false,
    ...extra,
  });
  const wait = (at?: Date | null) =>
    Math.abs(Math.round(((at?.getTime() ?? 0) - Date.now()) / 1000));

  it("waits as long as the person chose", async () => {
    for (const undoSeconds of [0, 10, 30, 60] as const) {
      await updatePreferences(db, "sam", { undoSeconds });
      const mail = draft();
      await saveDraft(db, "sam", mail);
      expect(wait((await queueDraft(db, "sam", mail.id))?.sendAt)).toBe(undoSeconds);
    }
  });

  it("can be planned, moved and stopped", async () => {
    const mail = draft();
    await saveDraft(db, "sam", mail);
    const tomorrow = new Date(Date.now() + DAY);
    await queueDraft(db, "sam", mail.id, tomorrow);
    expect(await sendDue(db)).toBe(0);
    const later = new Date(Date.now() + 2 * DAY);
    expect((await queueDraft(db, "sam", mail.id, later))?.sendAt).toEqual(later);
    expect(await listOutgoing(db, "sam")).toMatchObject([{ status: "queued", sendAt: later }]);
    expect(await cancelQueued(db, "sam", mail.id)).toMatchObject({ status: "draft" });
  });

  it("lets a new message change its sender, but not a reply", async () => {
    const mail = draft();
    await saveDraft(db, "sam", mail);
    expect(await saveDraft(db, "sam", { ...mail, mailboxId: "home" })).toMatchObject({
      id: mail.id,
      mailboxId: "home",
    });
    expect(await saveDraft(db, "sam", { ...mail, mailboxId: "eves" })).toBeNull();
    const reply = draft({ threadId: await receive("work", "Budget") });
    await saveDraft(db, "sam", reply);
    expect(await saveDraft(db, "sam", { ...reply, mailboxId: "home" })).toBeNull();
  });

  it("signs quick answers the way that mailbox signs", async () => {
    await updateMailbox(db, "sam", "work", { signature: "Sam Rivera\nAcme <Ltd>" });
    const id = await receive("work", "Budget");
    await answerThread(db, "sam", { threadId: id, text: "Yes" });
    const [row] = await db.select().from(outgoing);
    expect(row?.html).toBe(
      "<p>Yes</p><div data-signature><p>Sam Rivera<br>Acme &lt;Ltd&gt;</p></div>",
    );
  });

  describe("files", () => {
    const upload = (userId = "sam", size = 5, name = "cv.pdf") =>
      saveFile(db, userId, { name, mimeType: "application/pdf", data: Buffer.alloc(size, 1) });

    it("go out with the mail and can be opened from the conversation", async () => {
      const cv = await upload();
      const mail = draft({ fileIds: [cv.id] });
      expect(await saveDraft(db, "sam", mail)).toMatchObject({ files: [{ name: "cv.pdf" }] });
      await queueDraft(db, "sam", mail.id, new Date(0));
      const sent: OutgoingMail[] = [];
      await sendDue(db, () => ({ send: async (m) => void sent.push(m) }));
      expect(sent[0]?.files).toMatchObject([{ name: "cv.pdf", data: Buffer.alloc(5, 1) }]);
      const [row] = await db.select().from(outgoing);
      const found = await getThread(db, "sam", row?.threadId as string);
      expect(found?.hasAttachments).toBe(true);
      expect(found?.messages[0]?.attachments).toMatchObject([
        { name: "cv.pdf", downloadable: true },
      ]);
      expect(await removeFile(db, "sam", cv.id)).toBe(false);
    });

    it("stay private", async () => {
      const theirs = await upload("eve");
      expect(await readFile(db, "sam", theirs.id)).toBeNull();
      expect(await removeFile(db, "sam", theirs.id)).toBe(false);
      expect(await saveDraft(db, "sam", draft({ fileIds: [theirs.id] }))).toMatchObject({
        files: [],
      });
    });

    it("have a limit for each message", async () => {
      // Only the size is large, because storing real ones takes seconds.
      const size = MAX_FILES_BYTES / 2 + 1;
      const half = await upload();
      const other = await upload();
      await db.update(file).set({ size });
      await expect(saveDraft(db, "sam", draft({ fileIds: [half.id, other.id] }))).rejects.toThrow(
        "20 MB",
      );
    });

    it("are not sent without the one that went missing", async () => {
      const cv = await upload();
      const mail = draft({ fileIds: [cv.id] });
      await saveDraft(db, "sam", mail);
      await queueDraft(db, "sam", mail.id, new Date(0));
      await db.delete(file);
      const send = vi.fn();
      await sendDue(db, () => ({ send }));
      expect(send).not.toHaveBeenCalled();
      expect(await listOutgoing(db, "sam")).toMatchObject([
        { status: "failed", error: expect.stringContaining("missing") },
      ]);
    });

    it("lose paths and odd characters from their names", async () => {
      expect((await upload("sam", 1, "../../etc/pass\r\nwd")).name).toBe("passwd");
      expect((await upload("sam", 1, "  ")).name).toBe("File");
    });

    it("are cleared when they were left behind, but not when a draft needs them", async () => {
      const left = await upload();
      const needed = await upload();
      await saveDraft(db, "sam", draft({ fileIds: [needed.id] }));
      await removeLeftoverFiles(db, new Date(Date.now() + 3 * DAY));
      expect((await db.select().from(file)).map((f) => f.id)).toEqual([needed.id]);
      expect(left.id).not.toBe(needed.id);
      expect(await db.select().from(attachment)).toEqual([]);
    });
  });
});

describe("important notices", () => {
  const judged = (extra = {}) => ({
    lane: "read",
    ask: null,
    summary: "The card was refused.",
    dueSaid: null,
    dueAt: null,
    choices: [],
    notice: "Card payment to Lumen failed, retry by Friday",
    noticeUntil: null,
    rules: [],
    ...extra,
  });
  const arrive = async (extra = {}, sentAt = new Date(), to = "work") => {
    const id = await receiveMail(db, to, {
      subject: "Payment failed",
      from: maya,
      to: [],
      html: "<p>Refused</p>",
      sentAt,
    });
    await prepareNext(db, fakeModel([judged(extra)]).model);
    return id;
  };
  const texts = async (mailboxId?: string) => {
    const { notices, shelf } = await getNotices(db, "sam", mailboxId);
    return { notices: notices.length, shelf: shelf.length };
  };

  it("show once, move to the shelf, and stay until removed", async () => {
    const id = await arrive();
    expect((await getToday(db, "sam")).notices).toMatchObject([
      { threadId: id, text: "Card payment to Lumen failed, retry by Friday", from: maya },
    ]);
    expect(await setNotice(db, "eve", id, "gone")).toBe(false);
    await setNotice(db, "sam", id, "shelf");
    expect(await texts()).toEqual({ notices: 0, shelf: 1 });
    await setNotice(db, "sam", id, "gone");
    expect(await texts()).toEqual({ notices: 0, shelf: 0 });
  });

  it("go to the shelf when the mail is finished some other way", async () => {
    const id = await arrive();
    await updateThreads(db, "sam", [id], { status: "done" });
    expect(await texts()).toEqual({ notices: 0, shelf: 1 });
    await updateThreads(db, "sam", [id], { status: "trash" });
    expect(await texts()).toEqual({ notices: 0, shelf: 0 });
  });

  it("are for news, or for a date that is still ahead", async () => {
    const old = new Date(Date.now() - 9 * DAY);
    await arrive({}, old);
    expect(await texts()).toEqual({ notices: 0, shelf: 0 });
    const ahead = new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10);
    const id = await arrive({ noticeUntil: ahead }, old);
    expect(await texts()).toEqual({ notices: 1, shelf: 0 });
    await setNotice(db, "sam", id, "shelf");
    const after = new Date(Date.now() + 8 * DAY);
    expect((await getNotices(db, "sam", undefined, after)).shelf).toEqual([]);
  });

  it("are never made from mail that needs an answer", async () => {
    await arrive({ lane: "reply", ask: "Pay" });
    expect(await texts()).toEqual({ notices: 0, shelf: 0 });
  });

  it("show three at a time, and follow the mailbox in view", async () => {
    for (let i = 0; i < 4; i++) await arrive();
    await arrive({}, new Date(), "home");
    expect(await texts()).toEqual({ notices: 3, shelf: 0 });
    expect(await texts("home")).toEqual({ notices: 1, shelf: 0 });
  });
});
