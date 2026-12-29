import { and, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { bodyOf, noteEdit } from "../ai/lessons";
import type { Db } from "../db";
import {
  attachment,
  type CalendarPart,
  mailbox,
  message,
  outgoing,
  type Person,
  teamApproval,
  thread,
  tracking,
} from "../db/schema";
import { afterSending, beforeSending, type refreshMailbox } from "../features/sending";
import { afterLeaving, askApproval, beforeLeaving, needsApproval } from "../features/team/leave";
import { findMailbox, inView, writtenBy } from "./access";
import { type FileInfo, listFiles, MAX_FILES_BYTES, readFile } from "./files";
import { htmlToText, toSnippet } from "./html";
import { lockMailbox } from "./incoming";
import { getPreferences } from "./preferences";
import { type MailProvider, providerFor, type Receipt } from "./providers";
import { otherPeople, sortByRules } from "./rules";
import { withDone } from "./threads";
import { canTrack, startTracking } from "./tracking";

export type DraftInput = {
  id: string;
  mailboxId: string;
  threadId?: string | null;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  track: boolean;
  fileIds?: string[];
  calendar?: CalendarPart | null;
  /** The words the AI wrote, when it did. */
  written?: string | null;
};

export class TooLarge extends Error {}

/** Creates or updates a draft. The browser picks the ID, so retries never make duplicates. */
export async function saveDraft(db: Db, userId: string, input: DraftInput) {
  const { id, mailboxId, threadId = null, ...rest } = input;
  const files = await listFiles(db, userId, rest.fileIds ?? []);
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_FILES_BYTES)
    throw new TooLarge("Files can be 20 MB together. Remove one, or send a link instead.");
  // Only files that are theirs and still exist go along.
  const content = { ...rest, fileIds: files.map((f) => f.id) };
  if (!(await findMailbox(db, userId, mailboxId, "answer"))) return null;
  if (threadId) {
    const [owned] = await db
      .select({ id: thread.id })
      .from(thread)
      .where(and(eq(thread.id, threadId), eq(thread.mailboxId, mailboxId)));
    if (!owned) return null;
  }
  const [saved] = await db
    .insert(outgoing)
    .values({ id, mailboxId, threadId, userId, ...content })
    .onConflictDoUpdate({
      target: outgoing.id,
      // A new message may change its sender. A reply stays with the address that got the mail.
      set: { ...content, mailboxId, status: "draft", error: null, updatedAt: new Date() },
      setWhere: and(
        writtenBy(db, userId),
        or(eq(outgoing.mailboxId, mailboxId), isNull(outgoing.threadId)),
        sql`${outgoing.threadId} is not distinct from ${threadId}`,
        inArray(outgoing.status, ["draft", "failed"]),
      ),
    })
    .returning();
  return saved ? withFiles(db, userId, saved) : null;
}

/** Swaps the file IDs of a row for what the person needs to see. */
export async function withFiles<R extends { fileIds: string[] }>(db: Db, userId: string, row: R) {
  const { fileIds, ...rest } = row;
  return { ...rest, files: await listFiles(db, userId, fileIds) };
}

/**
 * Puts a draft on its way. Without a time it leaves after the undo time the person chose. In a
 * shared mailbox it may first need a yes from someone else: then its status is "held".
 */
export async function queueDraft(db: Db, userId: string, id: string, sendAt?: Date) {
  const { undoSeconds } = await getPreferences(db, userId);
  const [draft] = await db
    .select({ mailboxId: outgoing.mailboxId })
    .from(outgoing)
    .where(eq(outgoing.id, id));
  const held = Boolean(draft && (await needsApproval(db, userId, draft.mailboxId)));
  const leavesAt = sendAt ?? new Date(Date.now() + undoSeconds * 1000);
  const [queued] = await db
    .update(outgoing)
    .set({ status: held ? "held" : "queued", error: null, sendAt: held ? null : leavesAt })
    .where(
      and(
        eq(outgoing.id, id),
        writtenBy(db, userId),
        // Mail that is already waiting can be given another time.
        inArray(outgoing.status, ["draft", "failed", "held", "queued"]),
      ),
    )
    .returning();
  if (!queued) return null;
  if (held) await askApproval(db, queued, sendAt);
  return { ...queued, leavesAt };
}

/** Pulls mail back while it is still waiting. Returns null once it is on its way. */
export async function cancelQueued(db: Db, userId: string, id: string) {
  const [draft] = await db
    .update(outgoing)
    .set({ status: "draft", sendAt: null })
    .where(
      and(eq(outgoing.id, id), writtenBy(db, userId), inArray(outgoing.status, ["held", "queued"])),
    )
    .returning();
  // A yes was for the words as they were, so changed ones need a new one.
  if (draft) await db.delete(teamApproval).where(eq(teamApproval.outgoingId, id));
  return draft ? withFiles(db, userId, draft) : null;
}

export async function discardDraft(db: Db, userId: string, id: string) {
  const [gone] = await db
    .delete(outgoing)
    .where(
      and(
        eq(outgoing.id, id),
        writtenBy(db, userId),
        inArray(outgoing.status, ["draft", "failed"]),
      ),
    )
    .returning();
  return gone ?? null;
}

export async function listOutgoing(db: Db, userId: string, mailboxId?: string) {
  const found = await db
    .select({ row: outgoing, approval: teamApproval })
    .from(outgoing)
    .leftJoin(teamApproval, eq(teamApproval.outgoingId, outgoing.id))
    .where(
      and(
        inView(db, userId, mailboxId, outgoing.mailboxId),
        writtenBy(db, userId),
        inArray(outgoing.status, ["draft", "held", "queued", "sending", "failed"]),
      ),
    )
    .orderBy(desc(outgoing.updatedAt))
    .limit(200);
  const rows = found.map(({ row, approval }) => ({
    ...row,
    /** Why someone else said no, for a draft that came back. */
    refusedWith: approval?.state === "refused" ? approval.note : null,
  }));
  const files = await listFiles(db, userId, [...new Set(rows.flatMap((row) => row.fileIds))]);
  return rows.map(({ fileIds, ...row }) => ({
    ...row,
    files: fileIds.flatMap((id) => files.find((f) => f.id === id) ?? []),
  }));
}

/** One draft of theirs, whichever mailbox is in view. */
export async function findDraft(db: Db, userId: string, id: string) {
  const [found] = await db
    .select()
    .from(outgoing)
    .where(and(eq(outgoing.id, id), writtenBy(db, userId)));
  return found ?? null;
}

type Row = typeof outgoing.$inferSelect;

/** Files sent mail in its thread, then moves the thread to Waiting or Done. */
async function recordSent(
  db: Db,
  row: Row,
  me: Person,
  files: FileInfo[],
  trackingToken: string | null,
  receipt: Receipt | null,
) {
  const now = new Date();
  const text = htmlToText(row.html);
  const sorted = sortByRules({
    text,
    from: me,
    to: row.to,
    cc: row.cc,
    outgoing: true,
    myAddress: me.address,
  });
  const waiting = sorted.lane === "waiting";
  const next = {
    snippet: toSnippet(text),
    lastMessageAt: now,
    hasOutgoing: true,
    unread: false,
    snoozedUntil: null,
    status: waiting ? ("inbox" as const) : ("done" as const),
    lane: sorted.lane,
    ask: sorted.ask,
    dueAt: null,
    summary: null,
    choices: [],
    // Autopilot reads the conversation again, in case the reply promised something.
    preparedAt: null,
    prepareClaimedAt: null,
    prepareAttempts: 0,
    sortedBy: "rules" as const,
  };
  return db.transaction(async (tx) => {
    await lockMailbox(tx, row.mailboxId);
    let threadId = row.threadId;
    if (!threadId && receipt) {
      // Syncing may have seen this message first.
      const [known] = await tx
        .select({ id: thread.id })
        .from(thread)
        .where(and(eq(thread.mailboxId, row.mailboxId), eq(thread.externalId, receipt.threadId)));
      threadId = known?.id ?? null;
    }
    if (!threadId) {
      const [created] = await tx
        .insert(thread)
        .values({
          mailboxId: row.mailboxId,
          subject: row.subject || "No subject",
          people: otherPeople([...row.to, ...row.cc], me.address),
          messageCount: 0,
          ...next,
          ...(receipt && {
            externalId: receipt.threadId,
            remoteStatus: "done" as const,
            remoteUnread: false,
            remoteStarred: false,
          }),
        })
        .returning({ id: thread.id });
      threadId = created?.id ?? null;
    }
    if (!threadId) throw new Error("Thread missing after send.");
    const content = { html: row.html, text };
    const [saved] = await tx
      .insert(message)
      .values({
        threadId,
        subject: row.subject || "No subject",
        from: me,
        to: row.to,
        cc: row.cc,
        sentAt: now,
        outgoing: true,
        // The copy kept here is the original, without tracking links.
        ...content,
        externalId: receipt?.messageId ?? null,
        remoteLabels: receipt?.labels ?? [],
        rfcId: receipt?.rfcId ?? null,
        delivery: (receipt?.refused ?? []).map((r) => ({ ...r, at: now.toISOString() })),
      })
      .onConflictDoUpdate({ target: [message.threadId, message.externalId], set: content })
      .returning({ id: message.id });
    if (saved && files.length) {
      // Syncing may have listed them first. These ones can be opened from here.
      await tx.delete(attachment).where(eq(attachment.messageId, saved.id));
      await tx
        .insert(attachment)
        .values(files.map(({ id, ...file }) => ({ ...file, messageId: saved.id, fileId: id })));
    }
    await tx
      .update(thread)
      .set({
        ...withDone(next),
        ...(files.length > 0 && { hasAttachments: true }),
        messageCount: sql`(select count(*)::int from message m where m.thread_id = ${threadId})`,
      })
      .where(eq(thread.id, threadId));
    if (trackingToken && saved)
      await tx
        .update(tracking)
        .set({ messageId: saved.id })
        .where(eq(tracking.token, trackingToken));
    await tx
      .update(outgoing)
      .set({ status: "sent", threadId, updatedAt: now })
      .where(eq(outgoing.id, row.id));
    return saved ? { threadId, messageId: saved.id } : null;
  });
}

/** What a reply has to mention, taken from the latest message in the conversation. */
export async function replyTo(db: Db, threadId: string | null) {
  if (!threadId) return undefined;
  const [last] = await db
    .select({
      rfcId: message.rfcId,
      references: message.references,
      externalId: message.externalId,
      externalThreadId: thread.externalId,
    })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(eq(message.threadId, threadId))
    .orderBy(sql`${message.rfcId} is null`, desc(message.sentAt))
    .limit(1);
  return last;
}

/**
 * Sends everything that is due. Each row is claimed first, so two workers never send the same mail.
 * If a worker stops mid-send we cannot know whether it left, so we say so instead of sending twice.
 */
export async function sendDue(
  db: Db,
  providers: (box: typeof mailbox.$inferSelect) => MailProvider = providerFor,
  /** Reads the latest mail before a follow-up leaves. Tests bring their own. */
  refresh?: typeof refreshMailbox,
): Promise<number> {
  await db
    .update(outgoing)
    .set({
      status: "failed",
      error: "Sending was interrupted. Check with the recipient before sending again.",
    })
    .where(
      and(
        eq(outgoing.status, "sending"),
        lt(outgoing.claimedAt, new Date(Date.now() - 5 * 60_000)),
      ),
    );

  const due = db
    .select({ id: outgoing.id })
    .from(outgoing)
    .where(and(eq(outgoing.status, "queued"), lte(outgoing.sendAt, new Date())))
    .limit(10)
    .for("update", { skipLocked: true });
  const claimed = await db
    .update(outgoing)
    .set({ status: "sending", claimedAt: new Date() })
    .where(inArray(outgoing.id, due))
    .returning();

  for (const row of claimed) {
    const [box] = await db.select().from(mailbox).where(eq(mailbox.id, row.mailboxId));
    if (!box) continue;
    const leaving = await beforeLeaving(db, row, box);
    if (!leaving.go) {
      await db
        .update(outgoing)
        .set(leaving.hold ? { status: "held" } : { status: "failed", error: leaving.why })
        .where(eq(outgoing.id, row.id));
      if (leaving.hold) await askApproval(db, row, row.sendAt ?? undefined);
      continue;
    }
    const me = leaving.from;
    const writer = row.userId ?? box.userId;
    const release = await beforeSending(db, row, box, { refresh });
    if (!release.go) continue;
    const { extra } = release;
    let receipt: Receipt | null = null;
    let tracked: Awaited<ReturnType<typeof startTracking>> | null = null;
    try {
      const files = await Promise.all(row.fileIds.map((id) => readFile(db, writer, id)));
      if (files.includes(null)) throw new Error("An attached file is missing. Add it again.");
      if (row.track && canTrack()) tracked = await startTracking(db, box.id, row.html);
      const sent = await providers(box).send({
        ...row,
        from: me,
        html: (tracked?.html ?? row.html) + (extra?.html ?? ""),
        text: htmlToText(row.html) + (extra?.text ?? ""),
        headers: extra?.headers,
        reply: await replyTo(db, row.threadId),
        files: files.filter((f) => f !== null),
      });
      receipt = sent ?? null;
    } catch (error) {
      if (tracked) await db.delete(tracking).where(eq(tracking.token, tracked.token));
      await db
        .update(outgoing)
        .set({
          status: "failed",
          error: error instanceof Error ? error.message : "The mail service refused it.",
        })
        .where(eq(outgoing.id, row.id));
      continue;
    }
    try {
      const files = await listFiles(db, writer, row.fileIds);
      const filed = await recordSent(db, row, me, files, tracked?.token ?? null, receipt);
      if (filed) await afterLeaving(db, { row, box, ...filed });
      if (row.written)
        await noteEdit(db, {
          userId: writer,
          mailboxId: box.id,
          before: row.written,
          after: bodyOf(row.html),
        });
    } catch (error) {
      // It has left, so it must not go back to being sendable. Syncing files the mail service's own copy.
      console.error("Sent mail could not be filed:", error);
      await db.update(outgoing).set({ status: "sent" }).where(eq(outgoing.id, row.id));
    }
    await afterSending(db, row, box);
  }
  return claimed.length;
}
