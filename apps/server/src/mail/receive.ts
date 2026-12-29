import { eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  attachment,
  calendarMail,
  mailbox,
  message,
  type Person,
  thread,
  type Unsubscribe,
} from "../db/schema";
import { arrived } from "./arrive";
import { htmlToText, toSnippet } from "./html";
import { sortByRules } from "./rules";
import { judgeSender } from "./senders";

export type IncomingMail = {
  /** An existing conversation this belongs to. */
  threadId?: string;
  subject: string;
  from: Person;
  to: Person[];
  cc?: Person[];
  sentAt?: Date;
  html: string;
  unsubscribeUrl?: string | null;
  unsubscribe?: Unsubscribe;
  automated?: boolean;
  attachments?: { name: string; mimeType: string; size: number }[];
  /** An invitation, or an answer to one, for the calendar. */
  calendar?: string;
};

/**
 * Files one new message. Simple rules sort it at once, so it is useful within a moment.
 * Autopilot then reads it properly, because preparedAt is empty.
 */
export async function receiveMail(db: Db, mailboxId: string, mail: IncomingMail) {
  const text = htmlToText(mail.html);
  const sentAt = mail.sentAt ?? new Date();
  const threadId = await db.transaction(async (tx) => {
    const [box] = await tx.select().from(mailbox).where(eq(mailbox.id, mailboxId));
    if (!box) throw new Error("That mailbox no longer exists.");
    const sorted = sortByRules({
      text,
      from: mail.from,
      to: mail.to,
      outgoing: false,
      unsubscribeUrl: mail.unsubscribeUrl,
      automated: mail.automated,
      myAddress: box.address,
    });
    const fresh = {
      ...sorted,
      snippet: toSnippet(text),
      lastMessageAt: sentAt,
      unread: true,
      status: "inbox" as const,
      snoozedUntil: null,
      sortedBy: "rules" as const,
      dueAt: null,
      summary: null,
      choices: [],
      notice: null,
      noticeUntil: null,
      noticeState: null,
      preparedAt: null,
      prepareClaimedAt: null,
      prepareAttempts: 0,
    };
    let id = mail.threadId;
    if (id) {
      const [known] = await tx.select().from(thread).where(eq(thread.id, id)).for("update");
      if (!known || known.mailboxId !== mailboxId) throw new Error("That conversation is gone.");
      await tx
        .update(thread)
        .set({
          ...fresh,
          people: [mail.from, ...known.people.filter((p) => p.address !== mail.from.address)],
          messageCount: sql`${thread.messageCount} + 1`,
          hasAttachments: known.hasAttachments || Boolean(mail.attachments?.length),
        })
        .where(eq(thread.id, id));
    } else {
      const [created] = await tx
        .insert(thread)
        .values({
          ...fresh,
          mailboxId,
          subject: mail.subject || "No subject",
          people: [mail.from],
          hasAttachments: Boolean(mail.attachments?.length),
        })
        .returning({ id: thread.id });
      id = created?.id;
    }
    if (!id) throw new Error("The message was not saved.");
    const [saved] = await tx
      .insert(message)
      .values({
        threadId: id,
        subject: mail.subject || "No subject",
        from: mail.from,
        to: mail.to,
        cc: mail.cc ?? [],
        sentAt,
        html: mail.html,
        text,
        unsubscribeUrl: mail.unsubscribeUrl ?? null,
        unsubscribe: mail.unsubscribe ?? null,
        automated: mail.automated ?? false,
      })
      .returning({ id: message.id });
    if (saved && mail.attachments?.length)
      await tx
        .insert(attachment)
        .values(mail.attachments.map((file) => ({ ...file, messageId: saved.id })));
    if (saved && mail.calendar)
      await tx.insert(calendarMail).values({ messageId: saved.id, ics: mail.calendar });
    const { from, unsubscribeUrl, automated = false } = mail;
    const status = await judgeSender(tx, box, id, { from, unsubscribeUrl, automated });
    if (status) await tx.update(thread).set({ status }).where(eq(thread.id, id));
    return id;
  });
  await arrived(db, threadId, mail.from.address);
  return threadId;
}
