import { and, asc, desc, eq, gt, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  attachment,
  type Lane,
  message,
  type NoticeState,
  outgoing,
  type ThreadStatus,
  thread,
} from "../db/schema";
import { inView, ownedBy } from "./access";
import { listFiles } from "./files";
import { trackingFor } from "./tracking";

export const laneViews = ["reply", "waiting", "read", "rest"] as const;
export const threadViews = [...laneViews, "snoozed", "starred", "sent", "done", "trash"] as const;
export type ThreadView = (typeof threadViews)[number];

const PAGE = 50;
const isLane = (view: ThreadView): view is Lane => (laneViews as readonly string[]).includes(view);
const awake = () => or(isNull(thread.snoozedUntil), lte(thread.snoozedUntil, new Date())) as SQL;

function inPlace(view: ThreadView): SQL | undefined {
  if (isLane(view)) return and(eq(thread.status, "inbox"), eq(thread.lane, view), awake());
  if (view === "snoozed")
    return and(eq(thread.status, "inbox"), gt(thread.snoozedUntil, new Date()));
  if (view === "starred") return and(eq(thread.starred, true), sql`${thread.status} <> 'trash'`);
  if (view === "sent") return and(eq(thread.hasOutgoing, true), sql`${thread.status} <> 'trash'`);
  return eq(thread.status, view);
}

export const threadRow = {
  id: thread.id,
  mailboxId: thread.mailboxId,
  subject: thread.subject,
  snippet: thread.snippet,
  people: thread.people,
  messageCount: thread.messageCount,
  lastMessageAt: thread.lastMessageAt,
  hasAttachments: thread.hasAttachments,
  status: thread.status,
  unread: thread.unread,
  starred: thread.starred,
  snoozedUntil: thread.snoozedUntil,
  labels: thread.labels,
  lane: thread.lane,
  ask: thread.ask,
  dueAt: thread.dueAt,
  summary: thread.summary,
  hasPreparedReply: sql<boolean>`jsonb_array_length(${thread.choices}) > 0`,
  /**
   * When someone last opened tracked mail in this thread.
   * Names are written out because Drizzle drops table names from single-table selects.
   */
  seenAt: sql<Date | null>`(
    select max(tr.last_opened_at) from tracking tr
    inner join message m on m.id = tr.message_id
    where m.thread_id = "thread"."id"
  )`.mapWith((value) => (value ? new Date(value) : null)),
};

export type Cursor = { at: Date; id: string };

export async function listThreads(
  db: Db,
  userId: string,
  { view, cursor, mailboxId }: { view: ThreadView; cursor?: Cursor | null; mailboxId?: string },
) {
  const rows = await db
    .select(threadRow)
    .from(thread)
    .where(
      and(
        inView(db, userId, mailboxId, thread.mailboxId),
        inPlace(view),
        cursor
          ? sql`(${thread.lastMessageAt}, ${thread.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(thread.lastMessageAt), desc(thread.id))
    .limit(PAGE + 1);
  const threads = rows.slice(0, PAGE);
  const last = threads.at(-1);
  return {
    threads,
    nextCursor: rows.length > PAGE && last ? { at: last.lastMessageAt, id: last.id } : null,
  };
}

/** The latest mail in the inbox, for trying a rule out on. */
export const recentInbox = (db: Db, userId: string, mailboxId?: string) =>
  db
    .select(threadRow)
    .from(thread)
    .where(and(inView(db, userId, mailboxId, thread.mailboxId), eq(thread.status, "inbox")))
    .orderBy(desc(thread.lastMessageAt))
    .limit(40);

export async function countThreads(db: Db, userId: string, mailboxId?: string) {
  const rows = await db
    .select({
      lane: thread.lane,
      total: sql<number>`count(*)::int`,
      unread: sql<number>`(count(*) filter (where ${thread.unread}))::int`,
    })
    .from(thread)
    .where(
      and(inView(db, userId, mailboxId, thread.mailboxId), eq(thread.status, "inbox"), awake()),
    )
    .groupBy(thread.lane);
  const counts = Object.fromEntries(
    laneViews.map((lane) => [lane, { total: 0, unread: 0 }]),
  ) as Record<Lane, { total: number; unread: number }>;
  for (const { lane, total, unread } of rows) counts[lane] = { total, unread };
  return counts;
}

/** Points pictures that came with the message at this server. */
function showInlinePictures(html: string, files: { id: string; contentId: string | null }[]) {
  if (!/cid:/i.test(html)) return html;
  return html.replace(/cid:([^"'\s)>]+)/gi, (whole, id: string) => {
    let wanted = id;
    try {
      wanted = decodeURIComponent(id);
    } catch {}
    const file = files.find((f) => f.contentId === wanted || f.contentId === id);
    return file ? `/api/attachments/${file.id}` : whole;
  });
}

const omitFiles = ({ fileIds: _, ...rest }: typeof outgoing.$inferSelect) => rest;

export async function getThread(db: Db, userId: string, id: string) {
  const [found] = await db
    .select()
    .from(thread)
    .where(and(eq(thread.id, id), ownedBy(db, userId, thread.mailboxId)));
  if (!found) return null;
  const messages = await db
    .select({
      id: message.id,
      subject: message.subject,
      from: message.from,
      to: message.to,
      cc: message.cc,
      sentAt: message.sentAt,
      outgoing: message.outgoing,
      /** Who did not get it, and why. */
      delivery: message.delivery,
      html: message.html,
      text: message.text,
      unsubscribeUrl: message.unsubscribeUrl,
    })
    .from(message)
    .where(eq(message.threadId, id))
    .orderBy(asc(message.sentAt));
  const files = messages.length
    ? await db
        .select()
        .from(attachment)
        .where(
          inArray(
            attachment.messageId,
            messages.map((m) => m.id),
          ),
        )
    : [];
  const tracked = await trackingFor(
    db,
    messages.map((m) => m.id),
  );
  const [draft] = await db
    .select()
    .from(outgoing)
    .where(and(eq(outgoing.threadId, id), inArray(outgoing.status, ["draft", "failed"])))
    .orderBy(desc(outgoing.updatedAt))
    .limit(1);
  const { prepareClaimedAt: _claimed, prepareAttempts: _attempts, ...visible } = found;
  return {
    ...visible,
    draft: draft
      ? { ...omitFiles(draft), files: await listFiles(db, userId, draft.fileIds) }
      : null,
    messages: messages.map((m) => ({
      ...m,
      html: showInlinePictures(
        m.html,
        files.filter((file) => file.messageId === m.id),
      ),
      attachments: files
        .filter((file) => file.messageId === m.id && !file.contentId)
        .map(({ id, name, mimeType, size, partId, fileId }) => ({
          id,
          name,
          mimeType,
          size,
          // Sample mail lists files that do not exist.
          downloadable: partId !== null || fileId !== null,
        })),
      tracking: tracked.find((t) => t.messageId === m.id) ?? null,
    })),
  };
}

export type ThreadPatch = Partial<
  Pick<
    typeof thread.$inferSelect,
    "status" | "unread" | "starred" | "snoozedUntil" | "lane" | "labels"
  >
>;

/**
 * Every way to finish a conversation goes through here. Done also means read, unless the change says
 * otherwise, which only Undo does. It notes whether the mail service should file it as well.
 */
export function withDone<P extends { status?: ThreadStatus; unread?: boolean }>(patch: P) {
  if (patch.status !== "done") return patch;
  const toArchive = sql<boolean>`(select b.archive_on_done from mailbox b where b.id = "thread"."mailbox_id")`;
  // A notice that was still showing goes to the shelf, so finishing the mail does not lose it.
  const noticeState = sql<NoticeState | null>`case when "thread"."notice_state" = 'new' then 'shelf' else "thread"."notice_state" end`;
  return { unread: false, ...patch, toArchive, noticeState };
}

/** Applies a change and returns the earlier values, which is what Undo sends back. */
export async function updateThreads(db: Db, userId: string, ids: string[], patch: ThreadPatch) {
  return db.transaction(async (tx) => {
    const before = await tx
      .select({
        id: thread.id,
        status: thread.status,
        unread: thread.unread,
        starred: thread.starred,
        snoozedUntil: thread.snoozedUntil,
        lane: thread.lane,
        labels: thread.labels,
      })
      .from(thread)
      .where(and(inArray(thread.id, ids), ownedBy(tx as unknown as Db, userId, thread.mailboxId)))
      .for("update");
    if (before.length) {
      await tx
        .update(thread)
        .set({ ...withDone(patch), ...(patch.lane && { sortedBy: "person" as const }) })
        .where(
          inArray(
            thread.id,
            before.map((t) => t.id),
          ),
        );
    }
    return before;
  });
}
