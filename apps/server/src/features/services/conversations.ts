import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { activity, message, outgoing, thread } from "../../db/schema";
import type { ParsedMessage } from "../../gmail/parse";
import { lockMailbox } from "../../mail/incoming";
import type { Mailbox } from "../../mail/service";

const REPLY = /^\s*((re|aw|sv|antw|odp|res|r|vs|ynt)\s*(\[\d+\])?\s*[:\uff1a]\s*)+/i;
const FALLBACK_DAYS = 30;

/**
 * The conversation a message belongs to. IMAP does not say, so it is worked out: by the messages it
 * refers to, by messages that refer to it, and only for a reply without any references by subject.
 * Mail comes in newest first, so two parts of one conversation can turn out to belong together.
 */
export async function conversationOf(
  db: Db,
  box: Pick<Mailbox, "id">,
  mail: ParsedMessage,
  bySubject: boolean,
): Promise<string> {
  const refs = mail.references?.split(" ") ?? [];
  const own = mail.rfcId;
  const related = await db
    .selectDistinct({ id: thread.id, externalId: thread.externalId, at: thread.lastMessageAt })
    .from(thread)
    .leftJoin(message, eq(message.threadId, thread.id))
    .where(
      and(
        eq(thread.mailboxId, box.id),
        or(
          refs.length
            ? or(
                inArray(message.rfcId, refs),
                inArray(message.externalId, refs),
                inArray(thread.externalId, refs),
              )
            : undefined,
          own ? sql`position(${own} in coalesce(${message.references}, '')) > 0` : undefined,
          own ? eq(thread.externalId, own) : undefined,
          sql`false`,
        ),
      ),
    )
    .orderBy(asc(thread.lastMessageAt));
  const [keep, ...rest] = related.filter((t) => t.externalId);
  if (keep?.externalId) {
    if (rest.length)
      await joinThreads(
        db,
        box.id,
        keep.id,
        rest.map((t) => t.id),
      );
    return keep.externalId;
  }
  if (!refs.length && bySubject && REPLY.test(mail.subject)) {
    const subject = mail.subject.replace(REPLY, "").trim().toLowerCase();
    const others = [mail.from, ...mail.to, ...mail.cc].map((p) => p.address.toLowerCase());
    const [same] =
      // A subject like "Re: Hi" fits too many conversations.
      subject.length < 6
        ? []
        : await db
            .select({ externalId: thread.externalId })
            .from(thread)
            .where(
              and(
                eq(thread.mailboxId, box.id),
                sql`lower(regexp_replace(${thread.subject}, ${"^\\s*((re|aw|sv|antw|odp|res|r|vs|ynt)\\s*(\\[\\d+\\])?\\s*:\\s*)+"}, '', 'i')) = ${subject}`,
                sql`${thread.lastMessageAt} between ${new Date(mail.sentAt.getTime() - FALLBACK_DAYS * 86_400_000).toISOString()}::timestamptz and ${mail.sentAt.toISOString()}::timestamptz`,
                sql`exists (select 1 from jsonb_array_elements(${thread.people}) p where lower(p.value ->> 'address') in ${others})`,
                // Newsletters and notices repeat their subjects.
                sql`not exists (select 1 from message m where m.thread_id = ${thread.id} and m.automated)`,
              ),
            )
            .orderBy(sql`${thread.lastMessageAt} desc`)
            .limit(1);
    if (same?.externalId) return same.externalId;
  }
  return refs[0] ?? own ?? mail.externalId;
}

async function joinThreads(db: Db, mailboxId: string, keep: string, others: string[]) {
  await db.transaction(async (tx) => {
    await lockMailbox(tx, mailboxId);
    await tx.update(message).set({ threadId: keep }).where(inArray(message.threadId, others));
    await tx.update(outgoing).set({ threadId: keep }).where(inArray(outgoing.threadId, others));
    await tx.update(activity).set({ threadId: keep }).where(inArray(activity.threadId, others));
    await tx.delete(thread).where(inArray(thread.id, others));
  });
}
