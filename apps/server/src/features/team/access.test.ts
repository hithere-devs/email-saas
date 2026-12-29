import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "../../api/router";
import { openEmbedded } from "../../db";
import {
  activity,
  attachment,
  feature,
  mailbox,
  mailConnection,
  message,
  outgoing,
  type Role,
  rule,
  teamInvite,
  teamMember,
  teamNote,
  teamShare,
  thread,
  user,
} from "../../db/schema";
import { boxesFor, findAttachment } from "../../mail/access";
import { saveDraft } from "../../mail/outbox";
import { receiveMail } from "../../mail/receive";

/*
 * Walks through everything the browser can ask for, as each kind of person. A new procedure has to
 * be added below before this passes, so nobody forgets to think about who may use it.
 */

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const people = ["owner", "manager", "answerer", "reader", "removed", "stranger"] as const;
type Who = (typeof people)[number];
const maya = { name: "Maya Chen", address: "maya@x.example" };
const list = { name: "Weekly", address: "news@weekly.example" };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let ids = { thread: "", activity: "", rule: "", note: "", invite: "", attachment: "" };

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  await db
    .insert(user)
    .values(people.map((id) => ({ id, name: `The ${id}`, email: `${id}@t.example` })));
  await db.insert(feature).values(
    people.flatMap((userId) => [
      { userId, name: "team", on: true },
      { userId, name: "documents", on: true },
      { userId, name: "people", on: true, settings: { who: "everyone" } },
    ]),
  );
  await db.insert(mailbox).values([
    {
      id: "shared",
      userId: "owner",
      provider: "sample",
      name: "Support",
      label: "Support",
      address: "help@s.example",
      about: "secret about the owner",
      style: "secret style",
    },
    // Not shared with anyone. Nothing of it may ever show up for the others.
    { id: "private", userId: "owner", provider: "sample", name: "O", address: "o@s.example" },
    { id: "imap", userId: "owner", provider: "imap", name: "Shop", address: "shop@s.example" },
  ]);
  await db.insert(mailConnection).values({ mailboxId: "imap", name: "Fastmail", login: "shop" });
  await db.insert(teamShare).values({ mailboxId: "shared" });
  const roles: [Who, Role | "own"][] = [
    ["owner", "own"],
    ["manager", "manage"],
    ["answerer", "answer"],
    ["reader", "read"],
  ];
  await db
    .insert(teamMember)
    .values(roles.map(([userId, role]) => ({ mailboxId: "shared", userId, role })));
  const to = [{ name: "Support", address: "help@s.example" }];
  const id = await receiveMail(db, "shared", {
    subject: "Refund",
    from: maya,
    to,
    html: "<p>Can you refund me?</p>",
    attachments: [{ name: "a.pdf", mimeType: "application/pdf", size: 1 }],
  });
  await receiveMail(db, "shared", {
    subject: "This week",
    from: list,
    to,
    html: "<p>News</p>",
    unsubscribeUrl: "https://weekly.example/leave",
  });
  const spam = await receiveMail(db, "shared", { subject: "Win", from: list, to, html: "x" });
  await db.update(thread).set({ status: "spam" }).where(eq(thread.id, spam));
  await receiveMail(db, "private", { subject: "Hidden", from: maya, to, html: "<p>Psst</p>" });
  await db.update(thread).set({ notice: "Look", noticeState: "new" }).where(eq(thread.id, id));
  const [a] = await db
    .insert(activity)
    .values({ threadId: id, text: "Starred", before: { starred: false } })
    .returning();
  const [r] = await db
    .insert(rule)
    .values({ userId: "owner", mailboxId: "shared", text: "Star Maya", action: { starred: true } })
    .returning();
  const [n] = await db
    .insert(teamNote)
    .values({ threadId: id, userId: "owner", text: "Hm" })
    .returning();
  const [i] = await db
    .insert(teamInvite)
    .values({
      keyHash: "x",
      userId: "owner",
      mailboxIds: ["shared"],
      role: "read",
      expiresAt: new Date(Date.now() + 1e7),
    })
    .returning();
  const [f] = await db.select().from(attachment);
  // Written by the owner, so it is nobody else's to see, send or throw away.
  await saveDraft(db, "owner", {
    id: uuid(1),
    mailboxId: "shared",
    threadId: id,
    to: [maya],
    cc: [],
    bcc: [],
    subject: "Re: Refund",
    html: "<p>secret draft</p>",
    track: false,
  });
  ids = {
    thread: id,
    activity: a?.id ?? "",
    rule: r?.id ?? "",
    note: n?.id ?? "",
    invite: i?.id ?? "",
    attachment: f?.id ?? "",
  };
});

const as = (who: Who) =>
  appRouter.createCaller({
    db,
    user: { id: who, name: `The ${who}`, email: `${who}@t.example` } as never,
  });
/** Calls a procedure by its name, like "team.assign". */
const call = (who: Who, name: string, input: unknown) =>
  name
    .split(".")
    // biome-ignore lint/suspicious/noExplicitAny: every procedure has its own input
    .reduce<any>(
      (at, part) => at[part],
      as(who),
    )(input) as Promise<unknown>;

const draft = (id: string, mailboxId = "shared") => ({
  id,
  mailboxId,
  threadId: ids.thread,
  to: [maya],
  cc: [],
  bcc: [],
  subject: "Hi",
  html: "<p>Hi</p>",
  track: false,
});

type Right = "read" | "answer" | "manage" | "own";
const allowed: Record<Right, Who[]> = {
  read: ["owner", "manager", "answerer", "reader"],
  answer: ["owner", "manager", "answerer"],
  manage: ["owner", "manager"],
  own: ["owner"],
};
/** Changes and lookups by ID: who gets through. The others hear that it does not exist. */
const guarded: Record<string, { right: Right; input: () => unknown }> = {
  thread: { right: "read", input: () => ({ id: ids.thread }) },
  setNotice: { right: "answer", input: () => ({ threadId: ids.thread, state: "shelf" }) },
  answer: { right: "answer", input: () => ({ threadId: ids.thread, text: "Hello" }) },
  saveRule: {
    right: "manage",
    input: () => ({
      text: "Star it",
      fromAddress: null,
      action: { starred: true },
      applyTo: [ids.thread],
      mailboxId: "shared",
    }),
  },
  updateRule: { right: "manage", input: () => ({ id: ids.rule, enabled: false }) },
  deleteRule: { right: "manage", input: () => ({ id: ids.rule }) },
  undoActivity: { right: "answer", input: () => ({ id: ids.activity }) },
  receiveSample: { right: "answer", input: () => ({ mailboxId: "shared" }) },
  saveDraft: { right: "answer", input: () => draft(crypto.randomUUID()) },
  updateMailbox: { right: "manage", input: () => ({ id: "shared", label: "New" }) },
  removeMailbox: { right: "own", input: () => ({ id: "shared" }) },
  // The owner's draft. Not even someone who manages the mailbox may touch it.
  send: { right: "own", input: () => ({ id: uuid(1) }) },
  discardDraft: { right: "own", input: () => ({ id: uuid(1) }) },
  "team.share": { right: "own", input: () => ({ mailboxId: "shared" }) },
  "team.unshare": { right: "own", input: () => ({ mailboxId: "shared" }) },
  "team.updateShare": {
    right: "manage",
    input: () => ({ mailboxId: "shared", settings: { warn: false } }),
  },
  "team.invite": {
    right: "manage",
    input: () => ({ mailboxIds: ["shared"], role: "read", days: 3 }),
  },
  "team.revokeInvite": { right: "manage", input: () => ({ id: ids.invite }) },
  "team.updatePerson": {
    right: "manage",
    input: () => ({ mailboxId: "shared", userId: "reader", role: "answer" }),
  },
  "team.removePerson": {
    right: "manage",
    input: () => ({ mailboxId: "shared", userId: "manager" }),
  },
  "team.updateMe": { right: "read", input: () => ({ mailboxId: "shared", name: "Me" }) },
  "team.setState": { right: "answer", input: () => ({ threadId: ids.thread, state: "closed" }) },
  "team.note": { right: "read", input: () => ({ threadId: ids.thread, text: "Note" }) },
  "team.changeNote": { right: "manage", input: () => ({ id: ids.note, text: null }) },
  // How a mailbox signs in is only ever for its owner.
  "services.mailbox": { right: "own", input: () => ({ id: "imap" }) },
  "services.syncNow": { right: "own", input: () => ({ id: "imap" }) },
  "calendar.offer": {
    right: "answer",
    input: () => ({ threadId: ids.thread, starts: [new Date(Date.now() + 1e8)], length: 30 }),
  },
  "health.goOn": { right: "own", input: () => ({ mailboxId: "shared" }) },
  "screener.decide": {
    right: "manage",
    input: () => ({ who: [maya.address], allow: false, mailboxId: "shared", old: true }),
  },
  saveLessons: { right: "answer", input: () => ({ mailboxId: "shared", text: "Be brief" }) },
  "documents.look": { right: "read", input: () => ({ source: { attachmentId: ids.attachment } }) },
};
/** Lists and changes that say nothing happened, instead of failing. Whether something comes back. */
const quiet: Record<string, { right: Right; input: () => unknown; got: (r: never) => boolean }> = {
  mailboxes: { right: "read", input: () => undefined, got: (r: unknown[]) => r.length > 0 },
  counts: {
    right: "read",
    input: () => undefined,
    got: (r: Record<string, { total: number }>) => Object.values(r).some((lane) => lane.total > 0),
  },
  threads: {
    right: "read",
    input: () => ({ view: "reply" }),
    got: (r: { threads: unknown[] }) => r.threads.length > 0,
  },
  newsletters: {
    right: "answer",
    input: () => undefined,
    got: (r: unknown[]) => r.length > 0,
  },
  leaveNewsletters: {
    right: "answer",
    input: () => ({ senders: [{ address: list.address, mailboxId: "shared" }], old: "done" }),
    got: (r: { left: number }) => r.left > 0,
  },
  folders: { right: "read", input: () => undefined, got: (r: { spam: number }) => r.spam > 0 },
  // Who can only read has nothing to decide there.
  today: {
    right: "answer",
    input: () => undefined,
    got: (r: { decisions: unknown[]; notices: unknown[] }) =>
      r.decisions.length > 0 || r.notices.length > 0,
  },
  updateThreads: {
    right: "answer",
    input: () => ({ ids: [ids.thread], patch: { status: "done" } }),
    got: (r: unknown[]) => r.length > 0,
  },
  search: {
    right: "read",
    input: () => ({ query: "refund" }),
    got: (r: unknown[]) => r.length > 0,
  },
  contacts: { right: "read", input: () => undefined, got: (r: unknown[]) => r.length > 0 },
  autopilot: {
    right: "read",
    input: () => undefined,
    got: (r: { activity: unknown[] }) => r.activity.length > 0,
  },
  outgoing: { right: "own", input: () => undefined, got: (r: unknown[]) => r.length > 0 },
  draft: { right: "own", input: () => ({ id: uuid(1) }), got: (r: unknown) => r !== null },
  "team.overview": {
    right: "read",
    input: () => undefined,
    got: (r: { mailboxes: unknown[] }) => r.mailboxes.length > 0,
  },
  "team.names": { right: "read", input: () => undefined, got: (r: unknown[]) => r.length > 0 },
  "team.list": {
    right: "read",
    input: () => ({ tab: "nobody" }),
    got: (r: { threads: unknown[] }) => r.threads.length > 0,
  },
  "team.numbers": {
    right: "read",
    input: () => undefined,
    got: (r: { people: unknown[] }) => r.people.length > 0,
  },
  "team.conversation": {
    right: "read",
    input: () => ({ threadId: ids.thread }),
    got: (r: unknown) => r !== null,
  },
  "team.assign": {
    right: "answer",
    input: () => ({ threadIds: [ids.thread], to: "answerer" }),
    got: (r: { changed: number }) => r.changed > 0,
  },
  "people.list": {
    right: "read",
    input: () => ({}),
    got: (r: { people: unknown[] }) => r.people.length > 0,
  },
  "people.threads": {
    right: "read",
    input: () => ({ address: maya.address }),
    got: (r: { threads: unknown[] }) => r.threads.length > 0,
  },
  "people.files": {
    right: "read",
    input: () => ({ address: maya.address }),
    got: (r: unknown[]) => r.length > 0,
  },
  "people.facets": {
    right: "read",
    input: () => ({}),
    got: (r: { organisations: unknown[] }) => r.organisations.length > 0,
  },
  "team.present": {
    right: "read",
    input: () => ({ threadId: ids.thread, doing: "reading" }),
    got: (r: { ok: boolean }) => r.ok,
  },
};
/** Tested on their own below or in other files, because they need more than one step. */
const elsewhere = [
  "previewRule",
  "composeWithAi",
  "prepareAgain",
  "startTask",
  "unsend",
  "sent",
  "sentCounts",
  "sentNews",
  "team.clash",
  "team.approvals",
  "team.decide",
  "team.handOutNow",
  "people.get",
  "documents.parts",
  "documents.find",
  "documents.search",
  "health.overview",
  // The same door as health.goOn, but sample mail has nothing to look up.
  "health.recheck",
  // The same door as services.mailbox, but these talk to the mail service.
  "services.updateMailbox",
  "services.lookAgain",
  // Uses the same rule for what is in view as search does, but talks to the mail services.
  "findOlder",
];
/** Only about the person who asks: their account, choices, files and agent. */
const personal = [
  "welcome",
  "server",
  "addSampleMailbox",
  "connectGmail",
  "preferences",
  "updatePreferences",
  "removeFile",
  "features",
  "updateFeature",
  "agent",
  "task",
  "sayToTask",
  "answerCall",
  "stopTask",
  "removeTask",
  "taskList",
  "agentKnows",
  "addMemory",
  "saveSkill",
  "saveConnection",
  "connectionTools",
  "updateConnection",
  "updateTool",
  "forget",
  // Notes, tags and joined addresses are each person's own, also about people in shared mail.
  "people.update",
  "people.later",
  "people.addNote",
  "people.changeNote",
  "people.same",
  "people.join",
  "people.apart",
  "people.split",
  "people.writeAbout",
  "people.forgetAbout",
  "documents.stats",
  "documents.forgetAll",
  // Plans and what runs by them belong to whoever owns the mailbox, and are found by that person.
  "followups.plans",
  "followups.savePlan",
  "followups.deletePlan",
  "followups.list",
  "followups.running",
  "followups.forThread",
  "followups.expected",
  "followups.choose",
  "followups.start",
  "followups.change",
  "followups.send",
  "followups.skip",
  "followups.stop",
  "health.reachable",
  "health.never",
  "health.addNever",
  "health.allowAgain",
  "health.look",
  "services.choices",
  "services.lookUp",
  "services.connectOutlook",
  "services.connectImap",
  // Everyone has their own calendar. Invitations are only read in someone's own mailboxes.
  "calendar.sources",
  "calendar.connectGoogle",
  "calendar.addFeed",
  "calendar.addOwn",
  "calendar.removeSource",
  "calendar.updateCalendar",
  "calendar.refresh",
  "calendar.events",
  "calendar.event",
  "calendar.create",
  "calendar.change",
  "calendar.remove",
  "calendar.answer",
  "calendar.invitation",
  "calendar.answerInvitation",
  "calendar.propose",
  "calendar.addFromMail",
  "calendar.waiting",
  "calendar.next",
  "calendar.free",
  "calendar.taken",
  "calendar.release",
  // Only ever about someone's own devices.
  "phone.devices",
  "phone.addDevice",
  "phone.removeDevice",
  "phone.test",
  "savedTexts",
  "saveText",
  "usedText",
  "removeText",
  "lessons",
  "leftNewsletters",
  "undoTask",
  "triggers",
  "saveTrigger",
  "switchTrigger",
  "removeTrigger",
  // Promises, new senders and being away are only about someone's own mailboxes.
  "promises.list",
  "promises.change",
  "screener.waiting",
  "screener.choices",
  "screener.forget",
  "away.status",
  "apps.overview",
  "apps.asking",
  "apps.disconnect",
];

it("knows who may use every procedure there is", () => {
  const all = Object.keys(appRouter._def.procedures).sort();
  const known = [...Object.keys(guarded), ...Object.keys(quiet), ...elsewhere, ...personal].sort();
  expect(known).toEqual(all);
});

describe.each(people)("the %s", (who) => {
  it.each(Object.keys(guarded))("%s", async (name) => {
    const { right, input } = guarded[name] as (typeof guarded)[string];
    const result = call(who, name, input());
    if (allowed[right].includes(who)) await expect(result).resolves.toBeDefined();
    else await expect(result).rejects.toThrow(/no longer exists|only invite people|who manages/);
  });
  it.each(Object.keys(quiet))("%s", async (name) => {
    const { right, input, got } = quiet[name] as (typeof quiet)[string];
    const result = await call(who, name, input());
    expect(got(result as never)).toBe(allowed[right].includes(who));
    // The mailbox that is not shared never shows up for anyone else.
    if (who !== "owner") expect(JSON.stringify(result) ?? "").not.toMatch(/Hidden|o@s\.example/);
  });
});

it("shows what the owner wrote about themselves only to those who look after the mailbox", async () => {
  for (const who of ["answerer", "reader"] as const)
    expect(JSON.stringify(await as(who).mailboxes())).not.toContain("secret");
  expect(JSON.stringify(await as("manager").mailboxes())).toContain("secret about");
  // How it signs in is never part of it.
  expect(JSON.stringify(await as("manager").mailboxes())).not.toMatch(/accountId|historyId/);
});

it("lets nobody in who was taken out a moment ago, whatever they had open", async () => {
  await as("answerer").saveDraft(draft(uuid(9)));
  await as("answerer").send({ id: uuid(9), sendAt: new Date(Date.now() + 1e6) });
  await as("manager").team.removePerson({ mailboxId: "shared", userId: "answerer" });
  expect(await as("answerer").mailboxes()).toEqual([]);
  await expect(as("answerer").send({ id: uuid(9) })).rejects.toThrow("no longer exists");
  const [left] = await db
    .select()
    .from(outgoing)
    .where(eq(outgoing.id, uuid(9)));
  expect(left?.status).toBe("draft");
});

it("closes the mailbox to everyone at once when the owner turns sharing off", async () => {
  await as("owner").updateFeature({ name: "team", on: false });
  for (const who of ["manager", "answerer", "reader"] as const) {
    expect(await boxesFor(db, who)).toEqual([]);
    await expect(as(who).thread({ id: ids.thread })).rejects.toThrow("no longer exists");
    expect(await findAttachment(db, who, ids.attachment)).toBeNull();
  }
  expect((await as("owner").mailboxes()).find((b) => b.id === "shared")?.shared).toBe(false);
  // Nothing was thrown away.
  await as("owner").updateFeature({ name: "team", on: true });
  expect((await boxesFor(db, "reader")).map((b) => b.id)).toEqual(["shared"]);
});

it("keeps the attachment of a shared mailbox to those who may read it", async () => {
  expect(await findAttachment(db, "reader", ids.attachment)).not.toBeNull();
  expect(await findAttachment(db, "removed", ids.attachment)).toBeNull();
  expect(await findAttachment(db, "stranger", ids.attachment)).toBeNull();
});

it("never makes anyone else the owner, and nobody can take the owner out", async () => {
  for (const change of [
    () => as("manager").team.updatePerson({ mailboxId: "shared", userId: "owner", role: "read" }),
    () => as("manager").team.removePerson({ mailboxId: "shared", userId: "owner" }),
    () => as("owner").team.removePerson({ mailboxId: "shared", userId: "owner" }),
  ])
    await expect(change()).rejects.toThrow("no longer exists");
  await as("reader").team.removePerson({ mailboxId: "shared", userId: "reader" });
  expect(await boxesFor(db, "reader")).toEqual([]);
});

it("gives a rule for a shared mailbox to its owner, so autopilot uses it there", async () => {
  const made = await as("manager").saveRule({
    text: "Star it",
    fromAddress: maya.address,
    action: { starred: true },
    applyTo: [],
    mailboxId: "shared",
  });
  const [saved] = await db.select().from(rule).where(eq(rule.id, made.id));
  expect(saved?.userId).toBe("owner");
  // One without a mailbox is about their own mail and never about that of others.
  await as("manager").saveRule({
    text: "Label it",
    fromAddress: null,
    action: { label: "Mine" },
    applyTo: [ids.thread],
  });
  const [t] = await db.select().from(thread).where(eq(thread.id, ids.thread));
  expect(t?.labels).toEqual([]);
});

it("keeps sent mail and its opens to those who may read the mailbox", async () => {
  await db.insert(message).values({
    threadId: ids.thread,
    subject: "Re: Refund",
    from: { name: "Support", address: "help@s.example" },
    to: [maya],
    sentAt: new Date(),
    outgoing: true,
    html: "<p>Yes</p>",
    text: "Yes",
  });
  for (const who of people) {
    const sees = allowed.read.includes(who) ? 1 : 0;
    expect((await as(who).sent({})).mails).toHaveLength(sees);
    expect((await as(who).sentCounts()).sent).toBe(sees);
    expect((await as(who).sentNews({ since: 0 })).news).toEqual([]);
  }
});
