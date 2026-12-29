import { and, asc, desc, eq, gt, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  attachment,
  type Lane,
  mailbox,
  message,
  type NoticeState,
  outgoing,
  type ThreadStatus,
  teamSeen,
  thread,
} from "../db/schema";
import { recordStates, writersOf } from "../features/team/history";
import { boxesWithOwnMarks, boxIds, inView, may, starredFor, unreadFor, writtenBy } from "./access";
import { listFiles } from "./files";
import { trackingFor } from "./tracking";

export const laneViews = ["reply", "waiting", "read", "rest"] as const;
export const threadViews = [
  ...laneViews,
  "snoozed",
  "starred",
  "sent",
  "done",
  "spam",
  "held",
  "trash",
] as const;
export type ThreadView = (typeof threadViews)[number];

const PAGE = 50;
const isLane = (view: ThreadView): view is Lane => (laneViews as readonly string[]).includes(view);
const awake = () => or(isNull(thread.snoozedUntil), lte(thread.snoozedUntil, new Date())) as SQL;

function inPlace(view: ThreadView, userId: string): SQL | undefined {
  if (isLane(view)) return and(eq(thread.status, "inbox"), eq(thread.lane, view), awake());
  if (view === "snoozed")
    return and(eq(thread.status, "inbox"), gt(thread.snoozedUntil, new Date()));
  if (view === "starred")
    return and(starredFor(userId), sql`${thread.status} not in ('trash', 'spam')`);
  if (view === "sent")
    return and(eq(thread.hasOutgoing, true), sql`${thread.status} not in ('trash', 'spam')`);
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

/** The same for one person: what they read and starred, and who has it in a shared mailbox. */
export const rowFor = (userId: string) => ({
  ...threadRow,
  unread: unreadFor(userId),
  starred: starredFor(userId),
  holder: sql<string | null>`(
    select tc.assigned_to from team_case tc where tc.thread_id = "thread"."id"
  )`,
});

export type Cursor = { at: Date; id: string };

export async function listThreads(
  db: Db,
  userId: string,
  { view, cursor, mailboxId }: { view: ThreadView; cursor?: Cursor | null; mailboxId?: string },
) {
  const rows = await db
    .select(rowFor(userId))
    .from(thread)
    .where(
      and(
        inView(db, userId, mailboxId, thread.mailboxId),
        inPlace(view, userId),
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
    .select(rowFor(userId))
    .from(thread)
    .where(and(inView(db, userId, mailboxId, thread.mailboxId), eq(thread.status, "inbox")))
    .orderBy(desc(thread.lastMessageAt))
    .limit(40);

export async function countThreads(db: Db, userId: string, mailboxId?: string) {
  const rows = await db
    .select({
      lane: thread.lane,
      total: sql<number>`count(*)::int`,
      unread: sql<number>`(count(*) filter (where ${unreadFor(userId)}))::int`,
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

/** What is in the smaller folders, so the menu only shows the ones that hold something. */
export async function countFolders(db: Db, userId: string, mailboxId?: string) {
  const here = inView(db, userId, mailboxId, thread.mailboxId);
  const count = async (where: SQL | undefined) => {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(thread)
      .where(and(here, where));
    return row?.n ?? 0;
  };
  const [snoozed, spam, held, drafts] = await Promise.all([
    count(inPlace("snoozed", userId)),
    count(eq(thread.status, "spam")),
    count(eq(thread.status, "held")),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(outgoing)
      .where(
        and(
          inView(db, userId, mailboxId, outgoing.mailboxId),
          writtenBy(db, userId),
          inArray(outgoing.status, ["draft", "held", "queued", "failed"]),
        ),
      )
      .then(([row]) => row?.n ?? 0),
  ]);
  return { snoozed, spam, held, drafts };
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
  const [row] = await db
    .select({ thread, unread: unreadFor(userId), starred: starredFor(userId) })
    .from(thread)
    // Joined, so table names stay in place in the parts written as SQL.
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(and(eq(thread.id, id), may(userId, "read", thread.mailboxId)));
  if (!row) return null;
  const found = { ...row.thread, unread: row.unread, starred: row.starred };
  const messages = await db
    .select({
      id: message.id,
      subject: message.subject,
      from: message.from,
      to: message.to,
      cc: message.cc,
      sentAt: message.sentAt,
      outgoing: message.outgoing,
      /** Written by itself, because someone was away. */
      away: message.away,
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
    .where(
      and(
        eq(outgoing.threadId, id),
        inArray(outgoing.status, ["draft", "failed"]),
        writtenBy(db, userId),
      ),
    )
    .orderBy(desc(outgoing.updatedAt))
    .limit(1);
  const writers = await writersOf(db, userId, found.mailboxId, id);
  const { prepareClaimedAt: _claimed, prepareAttempts: _attempts, ...visible } = found;
  return {
    ...visible,
    draft: draft
      ? { ...omitFiles(draft), files: await listFiles(db, userId, draft.fileIds) }
      : null,
    messages: messages.map((m) => ({
      ...m,
      /** In a shared mailbox: who of you sent it. Null when it was this person, or came in. */
      sentBy: m.outgoing ? writers(m) : null,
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

/**
 * Applies a change and returns the earlier values, which is what Undo sends back. In a shared
 * mailbox, read and starred can be each person's own, and who can only read changes nothing else.
 */
export async function updateThreads(db: Db, userId: string, ids: string[], patch: ThreadPatch) {
  const ownMarks = await boxesWithOwnMarks(db, userId);
  return db.transaction(async (tx) => {
    const found = await tx
      .select({
        id: thread.id,
        mailboxId: thread.mailboxId,
        status: thread.status,
        unread: unreadFor(userId),
        starred: starredFor(userId),
        snoozedUntil: thread.snoozedUntil,
        lane: thread.lane,
        labels: thread.labels,
        lastMessageAt: thread.lastMessageAt,
        mayFile: sql<boolean>`"thread"."mailbox_id" in ${boxIds(userId, "answer")}`,
      })
      .from(thread)
      .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
      .where(and(inArray(thread.id, ids), may(userId, "read", thread.mailboxId)))
      .for("update", { of: thread });

    const { unread, starred, ...filing } = patch;
    const marks = {
      ...(unread !== undefined && { unread }),
      ...(starred !== undefined && { starred }),
    };
    const personal = found.filter((t) => ownMarks.has(t.mailboxId));
    if (Object.keys(marks).length)
      for (const t of personal)
        await mark(tx as unknown as Db, userId, t.id, { ...marks, lastMessageAt: t.lastMessageAt });

    const change = async (rows: typeof found, set: ThreadPatch) => {
      if (!rows.length || !Object.keys(set).length) return;
      await tx
        .update(thread)
        .set({ ...withDone(set), ...(set.lane && { sortedBy: "person" as const }) })
        .where(
          inArray(
            thread.id,
            rows.map((t) => t.id),
          ),
        );
    };
    const filed = found.filter((t) => t.mayFile);
    await change(
      filed.filter((t) => ownMarks.has(t.mailboxId)),
      filing,
    );
    await change(
      filed.filter((t) => !ownMarks.has(t.mailboxId)),
      patch,
    );
    if (filing.status || filing.lane)
      await recordStates(tx as unknown as Db, userId, filed, filing);

    return found
      .filter((t) => t.mayFile || (ownMarks.has(t.mailboxId) && Object.keys(marks).length > 0))
      .map(({ mailboxId: _, mayFile: __, lastMessageAt: ___, ...before }) => before);
  });
}

/** Notes for one person that they read or starred a conversation. */
async function mark(
  db: Db,
  userId: string,
  threadId: string,
  { unread, starred, lastMessageAt }: { unread?: boolean; starred?: boolean; lastMessageAt: Date },
) {
  const set = {
    // Read up to and including the latest mail, or up to just before it.
    ...(unread !== undefined && {
      readAt: unread
        ? sql`(select max(m.sent_at) - interval '1 millisecond' from message m where m.thread_id = ${threadId} and not m.outgoing)`
        : lastMessageAt,
    }),
    ...(starred !== undefined && { starred }),
  };
  await db
    .insert(teamSeen)
    .values({ threadId, userId, ...set })
    .onConflictDoUpdate({ target: [teamSeen.threadId, teamSeen.userId], set });
}
