import { and, asc, desc, eq, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { Db } from "../db";
import { attachment, calendarMail, mailbox, message, thread } from "../db/schema";
import { env } from "../env";
import { applySenderRules, lookBack } from "../mail/autopilot-rules";
import { toSnippet } from "../mail/html";
import { sortByRules } from "../mail/rules";
import { AccessLost, type GmailClient, GmailError, type GmailHistory } from "./client";
import { type ParsedMessage, parseMessage } from "./parse";

export type Mailbox = typeof mailbox.$inferSelect;
type Thread = typeof thread.$inferSelect;
type Message = typeof message.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Connect = (box: Mailbox) => GmailClient;

const IGNORED = ["DRAFT", "SPAM", "CHAT"];
const ignored = (labels: string[]) => labels.some((label) => IGNORED.includes(label));

/** Sending and syncing both write to a mailbox. One at a time, so a sent message is saved once. */
export const lockMailbox = (tx: Tx, mailboxId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${mailboxId}))`);

/*
 * Two things exist only here and move nothing in Gmail: waiting for an answer, and mail that was
 * marked done while the mailbox keeps such mail in the inbox. Both leave Gmail as it is. The one
 * exception is mail taken out of the trash, which has to go somewhere, so it goes to the inbox.
 */

/** The status a conversation should have in Gmail. pushChanges makes it so when it differs. */
export function statusInGmail({
  status,
  remoteStatus,
  lane,
  toArchive,
}: Pick<Thread, "status" | "remoteStatus" | "lane" | "toArchive">) {
  const onlyHere = (status === "inbox" && lane === "waiting") || (status === "done" && !toArchive);
  if (!onlyHere || !remoteStatus) return status;
  return remoteStatus === "trash" ? "inbox" : remoteStatus;
}
/** The same in SQL, for finding what still has to be sent. */
const wantedInGmail = sql`case
  when (${thread.status} = 'inbox' and ${thread.lane} = 'waiting')
    or (${thread.status} = 'done' and not ${thread.toArchive})
  then case when ${thread.remoteStatus} = 'trash' then 'inbox' else ${thread.remoteStatus} end
  else ${thread.status} end`;

/** What Gmail's labels say about a whole conversation. */
export function stateFromLabels(messages: string[][]) {
  const kept = messages.filter((labels) => !labels.includes("TRASH"));
  const some = (label: string) => kept.some((labels) => labels.includes(label));
  return {
    status: !kept.length
      ? ("trash" as const)
      : some("INBOX")
        ? ("inbox" as const)
        : ("done" as const),
    unread: some("UNREAD"),
    starred: some("STARRED"),
  };
}

function sortLatest(latest: Message, box: Mailbox) {
  const has = (label: string) => latest.remoteLabels.includes(label);
  if (!latest.outgoing) {
    if (has("CATEGORY_PROMOTIONS") || has("CATEGORY_SOCIAL") || has("CATEGORY_FORUMS"))
      return { lane: "rest" as const, ask: null };
    if (has("CATEGORY_UPDATES") && !latest.unsubscribeUrl)
      return { lane: "read" as const, ask: null };
  }
  return sortByRules({ ...latest, myAddress: box.address });
}

/**
 * Works a conversation out again from its messages. Changes made in Gmail win for what changed
 * there. Everything else keeps what the person did here.
 */
async function refreshThread(
  tx: Tx,
  box: Mailbox,
  before: Thread,
  { added, importing, now }: { added: boolean; importing: boolean; now: Date },
) {
  const messages = await tx
    .select()
    .from(message)
    .where(eq(message.threadId, before.id))
    .orderBy(asc(message.sentAt), asc(message.id));
  const latest = messages.at(-1);
  if (!latest) {
    await tx.delete(thread).where(eq(thread.id, before.id));
    return null;
  }
  const isNew = before.remoteStatus === null;
  const remote = stateFromLabels(messages.map((m) => m.remoteLabels));
  const files = await tx
    .select({ id: attachment.id })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .where(and(eq(message.threadId, before.id), isNull(attachment.contentId)))
    .limit(1);
  const others = [...messages]
    .reverse()
    .flatMap((m) => (m.outgoing ? [...m.to, ...m.cc] : [m.from]))
    .filter((p) => p.address.toLowerCase() !== box.address.toLowerCase());

  const newInbound = added && !latest.outgoing;
  const recent = latest.sentAt > lookBack(now);
  const sorted = added ? sortLatest(latest, box) : null;
  const lane = sorted?.lane ?? before.lane;

  // Compared with what Gmail said before, and not with the status here. Mail that is done here and
  // still in Gmail's inbox therefore stays done, until someone writes or moves it in Gmail.
  let status = before.status;
  if (isNew || newInbound || remote.status !== before.remoteStatus) status = remote.status;
  // Waiting is this app's own idea. Gmail files such mail away, and it should still wait here.
  if (lane === "waiting" && remote.status !== "trash" && status !== "trash") {
    if (added) status = recent ? "inbox" : remote.status;
    else if (before.status === "inbox") status = "inbox";
  }

  await tx
    .update(thread)
    .set({
      subject: messages[0]?.subject ?? before.subject,
      snippet: toSnippet(latest.text),
      people: [...new Map(others.map((p) => [p.address.toLowerCase(), p])).values()].slice(0, 30),
      messageCount: messages.length,
      lastMessageAt: latest.sentAt,
      hasAttachments: files.length > 0,
      hasOutgoing: messages.some((m) => m.outgoing),
      status,
      unread:
        isNew || newInbound || remote.unread !== before.remoteUnread
          ? remote.unread
          : before.unread,
      starred: isNew || remote.starred !== before.remoteStarred ? remote.starred : before.starred,
      remoteStatus: remote.status,
      remoteUnread: remote.unread,
      remoteStarred: remote.starred,
      ...(sorted && {
        ...sorted,
        sortedBy: "rules" as const,
        dueAt: null,
        summary: null,
        choices: [],
        notice: null,
        noticeUntil: null,
        noticeState: null,
        ...(newInbound && { snoozedUntil: null }),
        // Autopilot reads what is open now, not years of filed mail. Old mail only when it seems
        // to want something.
        preparedAt:
          importing && !(status === "inbox" && (recent || lane === "reply" || lane === "waiting"))
            ? now
            : null,
        prepareClaimedAt: null,
        prepareAttempts: 0,
      }),
    })
    .where(eq(thread.id, before.id));
  return { id: before.id, newInbound, from: latest.from.address };
}

/**
 * Notes on the sent mail who did not get it. Gmail puts the report in the same conversation. Other
 * servers name the original in the headers. Returns the address to tell the person about.
 */
async function noteReport(tx: Tx, box: Mailbox, threadId: string, mail: ParsedMessage) {
  let told: { address: string; reason: string } | null = null;
  for (const { address, state, reason } of mail.report) {
    const ids = mail.references?.split(" ") ?? [];
    const [sent] = await tx
      .select({ id: message.id, delivery: message.delivery })
      .from(message)
      .innerJoin(thread, eq(thread.id, message.threadId))
      .where(
        and(
          eq(thread.mailboxId, box.id),
          eq(message.outgoing, true),
          lte(message.sentAt, mail.sentAt),
          or(eq(message.threadId, threadId), ids.length ? inArray(message.rfcId, ids) : undefined),
          // Blind copies are not in the message, so anyone in the same conversation is believed.
          or(
            eq(message.threadId, threadId),
            sql`lower((${message.to} || ${message.cc})::text) like ${`%"${address.replace(/[%_\\]/g, "\\$&")}"%`}`,
          ),
        ),
      )
      .orderBy(desc(message.sentAt))
      .limit(1);
    if (!sent) continue;
    const others = sent.delivery.filter((d) => d.address !== address);
    const before = sent.delivery.find((d) => d.address === address);
    // A late "still trying" does not undo a failure.
    if (before?.state === "failed" && state === "delayed") continue;
    await tx
      .update(message)
      .set({ delivery: [...others, { address, state, reason, at: mail.sentAt.toISOString() }] })
      .where(eq(message.id, sent.id));
    if (state === "failed") told ??= { address, reason };
  }
  return told;
}

/** Saves messages of one conversation. Safe to repeat: known messages only get their labels updated. */
export async function saveMessages(
  db: Db,
  box: Mailbox,
  parsed: ParsedMessage[],
  { importing = false, now = new Date() } = {},
) {
  const usable = parsed.filter((m) => !ignored(m.labels));
  const first = usable[0];
  if (!first) return null;
  const saved = await db.transaction(async (tx) => {
    await lockMailbox(tx, box.id);
    const where = and(eq(thread.mailboxId, box.id), eq(thread.externalId, first.externalThreadId));
    let [row] = await tx.select().from(thread).where(where);
    row ??= (
      await tx
        .insert(thread)
        .values({
          mailboxId: box.id,
          externalId: first.externalThreadId,
          subject: first.subject,
          people: [],
          lane: "read",
          lastMessageAt: first.sentAt,
        })
        .returning()
    )[0];
    if (!row) throw new Error("The conversation was not saved.");

    let added = false;
    let failure: Awaited<ReturnType<typeof noteReport>> = null;
    for (const mail of usable) {
      const [known] = await tx
        .update(message)
        .set({ remoteLabels: mail.labels })
        .where(and(eq(message.threadId, row.id), eq(message.externalId, mail.externalId)))
        .returning({ id: message.id });
      if (known) {
        // Reports that came in before this app could read them. Old news, so nobody is told.
        if (mail.report.length) await noteReport(tx, box, row.id, mail);
        continue;
      }
      added = true;
      const [created] = await tx
        .insert(message)
        .values({
          threadId: row.id,
          externalId: mail.externalId,
          subject: mail.subject,
          from: mail.from,
          to: mail.to,
          cc: mail.cc,
          sentAt: mail.sentAt,
          outgoing:
            mail.labels.includes("SENT") ||
            mail.from.address.toLowerCase() === box.address.toLowerCase(),
          html: mail.html,
          text: mail.text,
          unsubscribeUrl: mail.unsubscribeUrl,
          automated: mail.automated,
          rfcId: mail.rfcId,
          references: mail.references,
          remoteLabels: mail.labels,
        })
        .returning({ id: message.id });
      if (created && mail.files.length)
        await tx
          .insert(attachment)
          .values(mail.files.map((file) => ({ ...file, messageId: created.id })));
      if (created && mail.calendar)
        await tx.insert(calendarMail).values({ messageId: created.id, ics: mail.calendar });
      if (mail.report.length) failure = (await noteReport(tx, box, row.id, mail)) ?? failure;
    }
    const refreshed = await refreshThread(tx, box, row, { added, importing, now });
    // This needs no reading by a model, and it has to be seen.
    if (refreshed && failure && !importing)
      await tx
        .update(thread)
        .set({
          lane: "read",
          ask: null,
          notice: `Not delivered to ${failure.address}: ${failure.reason.charAt(0).toLowerCase()}${failure.reason.slice(1)}`,
          noticeUntil: null,
          noticeState: "new",
          summary: `Your email did not reach ${failure.address}. ${failure.reason}.`,
          sortedBy: "model",
          preparedAt: now,
        })
        .where(eq(thread.id, row.id));
    return refreshed;
  });
  if (saved?.newInbound && !importing) await applySenderRules(db, saved.id, saved.from);
  return saved?.id ?? null;
}

async function inTurns<T>(items: T[], run: (item: T) => Promise<void>, together = 4) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(together, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
    }),
  );
}

const gone = (error: unknown) => error instanceof GmailError && error.status === 404;

async function fetchThread(
  db: Db,
  client: GmailClient,
  box: Mailbox,
  id: string,
  importing = false,
) {
  try {
    const { messages = [] } = await client.thread(id);
    await saveMessages(db, box, messages.map(parseMessage), { importing });
  } catch (error) {
    if (!gone(error)) throw error;
  }
}

/** Fetches what changed in Gmail since last time. */
export async function pullChanges(db: Db, client: GmailClient, box: Mailbox) {
  if (!box.historyId) return;
  const events: GmailHistory[] = [];
  let historyId = box.historyId;
  try {
    let pageToken: string | undefined;
    do {
      const page = await client.history(box.historyId, pageToken);
      events.push(...(page.history ?? []));
      historyId = page.historyId;
      pageToken = page.nextPageToken;
    } while (pageToken);
  } catch (error) {
    if (!gone(error)) throw error;
    // Gmail only keeps about a week of changes. After a longer break, look at everything again.
    await restartImport(db, client, box);
    return;
  }
  if (events.length) await applyEvents(db, client, box, events);
  await db.update(mailbox).set({ historyId }).where(eq(mailbox.id, box.id));
}

async function applyEvents(db: Db, client: GmailClient, box: Mailbox, events: GmailHistory[]) {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  const changes: { id: string; threadId: string; add: string[]; remove: string[] }[] = [];
  for (const event of events) {
    for (const { message: m } of event.messagesAdded ?? []) added.set(m.id, m.threadId);
    for (const { message: m } of event.messagesDeleted ?? []) {
      added.delete(m.id);
      removed.add(m.id);
    }
    for (const { message: m, labelIds } of event.labelsAdded ?? [])
      changes.push({ id: m.id, threadId: m.threadId, add: labelIds, remove: [] });
    for (const { message: m, labelIds } of event.labelsRemoved ?? [])
      changes.push({ id: m.id, threadId: m.threadId, add: [], remove: labelIds });
  }
  const touched = [...new Set([...added.keys(), ...removed, ...changes.map((c) => c.id)])];
  const known = new Map<string, { id: string; threadId: string; labels: string[] }>();
  for (let i = 0; i < touched.length; i += 500) {
    const rows = await db
      .select({
        id: message.id,
        externalId: message.externalId,
        threadId: message.threadId,
        labels: message.remoteLabels,
      })
      .from(message)
      .innerJoin(thread, eq(thread.id, message.threadId))
      .where(
        and(eq(thread.mailboxId, box.id), inArray(message.externalId, touched.slice(i, i + 500))),
      );
    for (const row of rows) if (row.externalId) known.set(row.externalId, row);
  }

  // Label changes and deletions need no further requests.
  const affected = new Set<string>();
  const unknownThreads = new Set<string>();
  for (const { id, threadId, add, remove } of changes) {
    const row = known.get(id);
    if (row) {
      row.labels = [...new Set([...row.labels.filter((l) => !remove.includes(l)), ...add])];
      affected.add(row.threadId);
    } else if (!added.has(id) && !removed.has(id) && add.includes("INBOX")) {
      // Older mail that was moved back to the inbox, or rescued from spam.
      unknownThreads.add(threadId);
    }
  }
  if (affected.size || removed.size)
    await db.transaction(async (tx) => {
      await lockMailbox(tx, box.id);
      for (const { id } of changes) {
        const row = known.get(id);
        if (row && !removed.has(id))
          await tx.update(message).set({ remoteLabels: row.labels }).where(eq(message.id, row.id));
      }
      for (const id of removed) {
        const row = known.get(id);
        if (!row) continue;
        await tx.delete(message).where(eq(message.id, row.id));
        affected.add(row.threadId);
      }
      if (!affected.size) return;
      const rows = await tx
        .select()
        .from(thread)
        .where(inArray(thread.id, [...affected]));
      for (const row of rows)
        await refreshThread(tx, box, row, { added: false, importing: false, now: new Date() });
    });

  const fresh = new Map<string, string[]>();
  for (const [id, threadId] of added) {
    if (!known.has(id)) fresh.set(threadId, [...(fresh.get(threadId) ?? []), id]);
  }
  const haveThread = new Set(
    fresh.size
      ? (
          await db
            .select({ externalId: thread.externalId })
            .from(thread)
            .where(and(eq(thread.mailboxId, box.id), inArray(thread.externalId, [...fresh.keys()])))
        ).map((t) => t.externalId)
      : [],
  );
  await inTurns([...new Set([...fresh.keys(), ...unknownThreads])], async (threadId) => {
    const ids = fresh.get(threadId) ?? [];
    // One new message in a known conversation is cheaper to fetch alone.
    if (haveThread.has(threadId) && ids.length === 1) {
      try {
        await saveMessages(db, box, [parseMessage(await client.message(ids[0] as string))]);
      } catch (error) {
        if (!gone(error)) throw error;
      }
    } else await fetchThread(db, client, box, threadId);
  });
}

/** Sends changes made here to Gmail: done, trash, read and star. */
export async function pushChanges(db: Db, client: GmailClient, box: Mailbox) {
  const waiting = await db
    .select()
    .from(thread)
    .where(
      and(
        eq(thread.mailboxId, box.id),
        sql`${thread.remoteStatus} is not null`,
        or(
          sql`${wantedInGmail} <> ${thread.remoteStatus}`,
          ne(thread.unread, thread.remoteUnread),
          ne(thread.starred, thread.remoteStarred),
        ),
      ),
    )
    .limit(20);
  for (const row of waiting) {
    const messages = await db
      .select({
        id: message.id,
        externalId: message.externalId,
        labels: message.remoteLabels,
        outgoing: message.outgoing,
      })
      .from(message)
      .where(and(eq(message.threadId, row.id), sql`${message.externalId} is not null`))
      .orderBy(asc(message.sentAt));
    const wanted = {
      status: statusInGmail(row),
      unread: row.unread,
      starred: row.starred,
    };
    const latest = messages.at(-1);
    const latestInbound = messages.findLast((m) => !m.outgoing) ?? latest;

    // Only messages we have seen are changed, never "the thread". A message that arrived
    // a moment ago therefore stays in the inbox instead of being filed unseen.
    for (const m of messages) {
      const labels = new Set(m.labels);
      const set = (label: string, on: boolean) => (on ? labels.add(label) : labels.delete(label));
      if (wanted.status !== row.remoteStatus) {
        set("TRASH", wanted.status === "trash");
        set("INBOX", wanted.status === "inbox" && (!m.outgoing || messages.length === 1));
      }
      if (wanted.unread !== row.remoteUnread) set("UNREAD", wanted.unread && m === latestInbound);
      if (wanted.starred !== row.remoteStarred) set("STARRED", wanted.starred && m === latest);
      m.labels = [...labels];
    }
    // Everything was sent by the user, so there is no inbound message to put back.
    if (wanted.status === "inbox" && latest && !messages.some((m) => m.labels.includes("INBOX")))
      latest.labels.push("INBOX");

    const groups = new Map<string, { ids: string[]; add: string[]; remove: string[] }>();
    const original = new Map(
      (
        await db
          .select({ id: message.id, labels: message.remoteLabels })
          .from(message)
          .where(eq(message.threadId, row.id))
      ).map((m) => [m.id, m.labels]),
    );
    for (const m of messages) {
      const had = original.get(m.id) ?? [];
      const add = m.labels.filter((l) => !had.includes(l));
      const remove = had.filter((l) => !m.labels.includes(l));
      if (!add.length && !remove.length) continue;
      const key = `${add}|${remove}`;
      const group = groups.get(key) ?? { ids: [], add, remove };
      group.ids.push(m.externalId as string);
      groups.set(key, group);
    }
    try {
      for (const { ids, add, remove } of groups.values())
        await client.changeLabels(ids, add, remove);
    } catch (error) {
      // The mail no longer exists there. The next pull will explain what happened to it.
      if (!(error instanceof GmailError && (error.status === 404 || error.status === 400)))
        throw error;
    }
    await db.transaction(async (tx) => {
      await lockMailbox(tx, box.id);
      for (const m of messages)
        await tx.update(message).set({ remoteLabels: m.labels }).where(eq(message.id, m.id));
      await tx
        .update(thread)
        .set({
          remoteStatus: wanted.status,
          remoteUnread: wanted.unread,
          remoteStarred: wanted.starred,
          ...(wanted.status !== row.remoteStatus && { toArchive: false }),
        })
        .where(eq(thread.id, row.id));
    });
  }
  return waiting.length;
}

/*
 * The inbox comes first, so the app is useful within seconds. The rest follows behind it.
 * Stages from REFRESH on look at mail we already have too, after missing changes for a while.
 */
const REFRESH = 10;
const BATCH = 8;
const stages = () => [
  "in:inbox newer_than:30d",
  `newer_than:${env().IMPORT_DAYS}d -in:spam -in:trash -in:drafts -in:chats`,
];

async function restartImport(db: Db, client: GmailClient, box: Mailbox) {
  const { historyId } = await client.profile();
  await db
    .update(mailbox)
    .set({ historyId, syncState: "importing", importStage: REFRESH, importPageToken: null })
    .where(eq(mailbox.id, box.id));
}

/** Imports the next few conversations, newest first. Picks up where it stopped after a restart. */
export async function importNext(db: Db, client: GmailClient, box: Mailbox) {
  const query = stages()[box.importStage % REFRESH];
  if (!query) return;
  const page = await client.listThreads(query, box.importPageToken, BATCH);
  const ids = (page.threads ?? []).map((t) => t.id);
  const have =
    box.importStage >= REFRESH || !ids.length
      ? []
      : await db
          .select({ externalId: thread.externalId })
          .from(thread)
          .where(and(eq(thread.mailboxId, box.id), inArray(thread.externalId, ids)));
  const missing = ids.filter((id) => !have.some((t) => t.externalId === id));
  await inTurns(missing, (id) => fetchThread(db, client, box, id, true));

  const stage = page.nextPageToken ? box.importStage : box.importStage + 1;
  const finished = !stages()[stage % REFRESH];
  await db
    .update(mailbox)
    .set({
      importStage: finished ? 0 : stage,
      importPageToken: page.nextPageToken ?? null,
      importedThreads: sql`${mailbox.importedThreads} + ${missing.length}`,
      ...(finished && { syncState: "ready" as const }),
    })
    .where(eq(mailbox.id, box.id));
}

const POLL_SECONDS = 15;
const CLAIM_MINUTES = 5;

/** Syncs the mailbox that has waited longest. Returns false when none is due. */
export async function syncNext(db: Db, connect: Connect, now = new Date()) {
  const due = db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(
      and(
        eq(mailbox.provider, "gmail"),
        ne(mailbox.syncState, "reconnect"),
        or(isNull(mailbox.nextSyncAt), lte(mailbox.nextSyncAt, now)),
        or(
          isNull(mailbox.syncClaimedAt),
          lt(mailbox.syncClaimedAt, new Date(now.getTime() - CLAIM_MINUTES * 60_000)),
        ),
      ),
    )
    .orderBy(sql`${mailbox.nextSyncAt} asc nulls first`)
    .limit(1)
    .for("update", { skipLocked: true });
  const [box] = await db
    .update(mailbox)
    .set({ syncClaimedAt: now })
    .where(inArray(mailbox.id, due))
    .returning();
  if (!box) return false;

  const reload = async () =>
    (await db.select().from(mailbox).where(eq(mailbox.id, box.id)))[0] ?? box;
  try {
    const client = connect(box);
    await pushChanges(db, client, box);
    await pullChanges(db, client, box);
    const current = await reload();
    // Import only with what is left over this minute, so daily use is never held up by it.
    const affordable = client.budget.left() > BATCH * 120 + 500;
    if (current.syncState === "importing" && affordable) await importNext(db, client, current);
    const importing = (await reload()).syncState === "importing";
    const wait = !importing ? POLL_SECONDS : affordable ? 0 : 5;
    await db
      .update(mailbox)
      .set({
        syncClaimedAt: null,
        syncFailures: 0,
        syncedAt: new Date(),
        nextSyncAt: new Date(Date.now() + wait * 1000),
      })
      .where(eq(mailbox.id, box.id));
  } catch (error) {
    const lost = error instanceof AccessLost;
    if (!lost) console.error("Gmail sync failed, will try again:", error);
    await db
      .update(mailbox)
      .set({
        syncClaimedAt: null,
        syncFailures: sql`${mailbox.syncFailures} + 1`,
        nextSyncAt: new Date(
          Date.now() + Math.min(POLL_SECONDS * 2 ** box.syncFailures, 900) * 1000,
        ),
        ...(lost && { syncState: "reconnect" as const }),
      })
      .where(eq(mailbox.id, box.id));
  }
  return true;
}
