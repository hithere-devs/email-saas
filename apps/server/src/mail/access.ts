import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db";
import { attachment, mailbox, message, thread } from "../db/schema";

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

export async function findMailbox(db: Db, userId: string, mailboxId?: string) {
  const [found] = await db
    .select()
    .from(mailbox)
    .where(and(eq(mailbox.userId, userId), mailboxId ? eq(mailbox.id, mailboxId) : undefined))
    .orderBy(mailbox.createdAt)
    .limit(1);
  return found ?? null;
}

export async function findAttachment(db: Db, userId: string, id: string) {
  const [found] = await db
    .select({
      name: attachment.name,
      mimeType: attachment.mimeType,
      partId: attachment.partId,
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
