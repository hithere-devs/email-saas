import { and, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import type { Db } from "../db";
import { mailbox, message, outgoing, type Person, thread, tracking } from "../db/schema";
import { env } from "../env";
import { lockMailbox } from "../gmail/sync";
import { ownedBy } from "./access";
import { htmlToText, toSnippet } from "./html";
import { type MailProvider, providerFor, type Receipt } from "./providers";
import { otherPeople, sortByRules } from "./rules";
import { withDone } from "./threads";
import { startTracking } from "./tracking";

export const UNDO_SECONDS = 10;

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
};

/** Creates or updates a draft. The browser picks the ID, so retries never make duplicates. */
export async function saveDraft(db: Db, userId: string, input: DraftInput) {
  const { id, mailboxId, threadId = null, ...content } = input;
  const [box] = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(and(eq(mailbox.id, mailboxId), eq(mailbox.userId, userId)));
  if (!box) return null;
  if (threadId) {
    const [owned] = await db
      .select({ id: thread.id })
      .from(thread)
      .where(and(eq(thread.id, threadId), eq(thread.mailboxId, mailboxId)));
    if (!owned) return null;
  }
  const [saved] = await db
    .insert(outgoing)
    .values({ id, mailboxId, threadId, ...content })
    .onConflictDoUpdate({
      target: outgoing.id,
      set: { ...content, status: "draft", error: null, updatedAt: new Date() },
      setWhere: and(
        eq(outgoing.mailboxId, mailboxId),
        inArray(outgoing.status, ["draft", "failed"]),
      ),
    })
    .returning();
  return saved ?? null;
}

export async function queueDraft(db: Db, userId: string, id: string, sendAt?: Date) {
  const [queued] = await db
    .update(outgoing)
    .set({
      status: "queued",
      error: null,
      sendAt: sendAt ?? new Date(Date.now() + UNDO_SECONDS * 1000),
    })
    .where(
      and(
        eq(outgoing.id, id),
        ownedBy(db, userId, outgoing.mailboxId),
        inArray(outgoing.status, ["draft", "failed"]),
      ),
    )
    .returning();
  return queued ?? null;
}

/** Pulls mail back while it is still waiting. Returns null once it is on its way. */
export async function cancelQueued(db: Db, userId: string, id: string) {
  const [draft] = await db
    .update(outgoing)
    .set({ status: "draft", sendAt: null })
    .where(
      and(
        eq(outgoing.id, id),
        ownedBy(db, userId, outgoing.mailboxId),
        eq(outgoing.status, "queued"),
      ),
    )
    .returning();
  return draft ?? null;
}

export async function discardDraft(db: Db, userId: string, id: string) {
  const [gone] = await db
    .delete(outgoing)
    .where(
      and(
        eq(outgoing.id, id),
        ownedBy(db, userId, outgoing.mailboxId),
        inArray(outgoing.status, ["draft", "failed"]),
      ),
    )
    .returning();
  return gone ?? null;
}

export async function listOutgoing(db: Db, userId: string) {
  return db
    .select()
    .from(outgoing)
    .where(
      and(
        ownedBy(db, userId, outgoing.mailboxId),
        inArray(outgoing.status, ["draft", "queued", "sending", "failed"]),
      ),
    )
    .orderBy(desc(outgoing.updatedAt))
    .limit(100);
}

type Row = typeof outgoing.$inferSelect;

/** Files sent mail in its thread, then moves the thread to Waiting or Done. */
async function recordSent(
  db: Db,
  row: Row,
  me: Person,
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
  await db.transaction(async (tx) => {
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
      })
      .onConflictDoUpdate({ target: [message.threadId, message.externalId], set: content })
      .returning({ id: message.id });
    await tx
      .update(thread)
      .set({
        ...withDone(next),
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
  });
}

/** What a reply has to mention, taken from the latest message in the conversation. */
async function replyTo(db: Db, threadId: string | null) {
  if (!threadId) return undefined;
  const [last] = await db
    .select({
      rfcId: message.rfcId,
      references: message.references,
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
    const me = { name: box.name, address: box.address };
    let receipt: Receipt | null = null;
    let tracked: Awaited<ReturnType<typeof startTracking>> | null = null;
    try {
      if (row.track) tracked = await startTracking(db, box.id, row.html, env().APP_URL);
      const sent = await providers(box).send({
        ...row,
        from: me,
        html: tracked?.html ?? row.html,
        text: htmlToText(row.html),
        reply: await replyTo(db, row.threadId),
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
    await recordSent(db, row, me, tracked?.token ?? null, receipt);
  }
  return claimed.length;
}
