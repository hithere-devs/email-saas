import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import { mailbox, message, thread } from "../db/schema";
import { env } from "../env";
import { applyLabels, saveMessages, syncDue } from "../mail/incoming";
import type { MailQuery } from "../mail/query";
import type { Mailbox, MailService } from "../mail/service";
import { type GmailClient, GmailError, type GmailHistory } from "./client";
import { composeRaw } from "./compose";
import { findPart, parseMessage } from "./parse";

export type { Mailbox } from "../mail/service";
export type Connect = (box: Mailbox) => GmailClient;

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
  const relabelled = new Set<string>();
  const unknownThreads = new Set<string>();
  for (const { id, threadId, add, remove } of changes) {
    const row = known.get(id);
    if (row) {
      row.labels = [...new Set([...row.labels.filter((l) => !remove.includes(l)), ...add])];
      relabelled.add(id);
    } else if (!added.has(id) && !removed.has(id) && add.includes("INBOX")) {
      // Older mail that was moved back to the inbox, or rescued from spam.
      unknownThreads.add(threadId);
    }
  }
  await applyLabels(
    db,
    box,
    [...known].flatMap(([id, row]) => (relabelled.has(id) && !removed.has(id) ? [row] : [])),
    [...known].flatMap(([id, row]) => (removed.has(id) ? [row] : [])),
  );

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

/*
 * The inbox comes first, so the app is useful within seconds. The rest follows behind it.
 * Stages from REFRESH on look at mail we already have too, after missing changes for a while.
 */
const REFRESH = 10;
const BATCH = 8;
const MAIL = "-in:spam -in:trash -in:drafts -in:chats";
/** 0 days means everything there is. */
const stages = ({ importDays }: Pick<Mailbox, "importDays">) => {
  const days = importDays ?? env().IMPORT_DAYS;
  return [
    "in:inbox newer_than:30d",
    "in:spam newer_than:30d",
    days ? `newer_than:${days}d ${MAIL}` : MAIL,
  ];
};
/** The place to start again when someone wants more of their older mail. */
export const OLDER = 2;

async function restartImport(db: Db, client: GmailClient, box: Mailbox) {
  const { historyId } = await client.profile();
  await db
    .update(mailbox)
    .set({ historyId, syncState: "importing", importStage: REFRESH, importPageToken: null })
    .where(eq(mailbox.id, box.id));
}

/** Imports the next few conversations, newest first. Picks up where it stopped after a restart. */
export async function importNext(db: Db, client: GmailClient, box: Mailbox) {
  const all = stages(box);
  const query = all[box.importStage % REFRESH];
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
  const finished = !all[stage % REFRESH];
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

const day = (date: Date) => date.toISOString().slice(0, 10).replaceAll("-", "/");
/** The way Gmail wants to be asked. */
function inTheirWords(query: MailQuery) {
  const quoted = (text: string) => `"${text.replaceAll('"', " ")}"`;
  return [
    query.text,
    query.from && `from:${quoted(query.from)}`,
    query.to && `to:${quoted(query.to)}`,
    query.before && `before:${day(query.before)}`,
    query.after && `after:${day(query.after)}`,
    query.hasAttachment && "has:attachment",
    query.unread && "is:unread",
    query.starred && "is:starred",
  ]
    .filter(Boolean)
    .join(" ");
}

export function gmailService(client: GmailClient): MailService {
  return {
    every: 15,
    pull: (db, box) => pullChanges(db, client, box),
    importNext: (db, box) => importNext(db, client, box),
    canImport: () => client.budget.left() > BATCH * 120 + 500,
    async change(_db, _box, changes) {
      try {
        for (const { ids, add, remove } of changes) await client.changeLabels(ids, add, remove);
      } catch (error) {
        // The mail no longer exists there. The next pull will explain what happened to it.
        if (!(error instanceof GmailError && (error.status === 404 || error.status === 400)))
          throw error;
      }
    },
    async send({ reply, ...mail }) {
      const raw = await composeRaw({
        ...mail,
        inReplyTo: reply?.rfcId,
        references: reply?.references,
      });
      const sent = await client.send(raw, reply?.externalThreadId);
      return { messageId: sent.id, threadId: sent.threadId, labels: sent.labelIds ?? ["SENT"] };
    },
    async read(messageId) {
      try {
        return parseMessage(await client.message(messageId));
      } catch (error) {
        if (gone(error)) return null;
        throw error;
      }
    },
    async find(db, box, query, limit) {
      const words = inTheirWords(query);
      if (!words) return;
      const { threads = [] } = await client.listThreads(`${words} ${MAIL}`, null, limit);
      const ids = threads.map((t) => t.id);
      const have = ids.length
        ? await db
            .select({ externalId: thread.externalId })
            .from(thread)
            .where(and(eq(thread.mailboxId, box.id), inArray(thread.externalId, ids)))
        : [];
      const missing = ids.filter((id) => !have.some((t) => t.externalId === id));
      await inTurns(missing, (id) => fetchThread(db, client, box, id, true), 6);
    },
    async file(messageId, partId) {
      const part = findPart((await client.message(messageId)).payload, partId);
      const data =
        part?.body?.data ??
        (part?.body?.attachmentId &&
          (await client.attachment(messageId, part.body.attachmentId)).data);
      return data ? Buffer.from(data, "base64url") : null;
    },
  };
}

/** Syncs the Gmail mailbox that has waited longest. Returns false when none is due. */
export const syncNext = async (db: Db, connect: Connect, now = new Date()) =>
  Boolean(
    await syncDue(db, {
      providers: ["gmail"],
      connect: (box) => gmailService(connect(box)),
      now,
    }),
  );
