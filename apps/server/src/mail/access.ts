import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db";
import { attachment, mailbox, message, preferences, thread } from "../db/schema";
import type { MailboxPatch } from "./preferences";

/**
 * Every mail query goes through this. It limits rows to mailboxes the user owns,
 * so an ID from someone else's mailbox behaves as if it does not exist.
 */
export function ownedBy(db: Db, userId: string, column: PgColumn): SQL {
  return inArray(
    column,
    db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.userId, userId)),
  );
}

/**
 * The mail in view: one mailbox, or all of them together. Mailboxes the person left out of the
 * combined view stay out of it, unless that would leave nothing to show.
 */
export function inView(db: Db, userId: string, mailboxId: string | undefined, column: PgColumn) {
  const mine = eq(mailbox.userId, userId);
  const shown = mailboxId
    ? eq(mailbox.id, mailboxId)
    : sql`(${mailbox.inCombined} or not exists (
        select 1 from mailbox other where other.user_id = ${userId} and other.in_combined
      ))`;
  return inArray(column, db.select({ id: mailbox.id }).from(mailbox).where(and(mine, shown)));
}

export async function findMailbox(db: Db, userId: string, mailboxId?: string) {
  const [found] = await db
    .select()
    .from(mailbox)
    .leftJoin(preferences, eq(preferences.userId, mailbox.userId))
    .where(and(eq(mailbox.userId, userId), mailboxId ? eq(mailbox.id, mailboxId) : undefined))
    .orderBy(sql`${mailbox.id} is distinct from ${preferences.defaultMailboxId}`, mailbox.createdAt)
    .limit(1);
  return found?.mailbox ?? null;
}

/** Changes how one mailbox looks and works. Returns false when it is not theirs. */
export async function updateMailbox(
  db: Db,
  userId: string,
  mailboxId: string,
  patch: MailboxPatch,
) {
  // An emptied style goes back to being learned from sent mail.
  const style =
    patch.style === undefined
      ? {}
      : { styleBy: patch.style.trim() ? ("person" as const) : null, styleAt: null };
  return db.transaction(async (tx) => {
    const [saved] = await tx
      .update(mailbox)
      .set({ ...patch, ...style })
      .where(and(eq(mailbox.id, mailboxId), eq(mailbox.userId, userId)))
      .returning({ id: mailbox.id });
    // Whatever was still on its way to the archive now stays in the inbox there.
    if (saved && patch.archiveOnDone === false)
      await tx.update(thread).set({ toArchive: false }).where(eq(thread.mailboxId, mailboxId));
    return Boolean(saved);
  });
}

export async function findAttachment(db: Db, userId: string, id: string) {
  const [found] = await db
    .select({
      name: attachment.name,
      mimeType: attachment.mimeType,
      partId: attachment.partId,
      fileId: attachment.fileId,
      contentId: attachment.contentId,
      externalId: message.externalId,
      box: mailbox,
    })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(and(eq(attachment.id, id), eq(mailbox.userId, userId)));
  return found ?? null;
}
