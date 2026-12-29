import { and, desc, eq, gt, or, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { promise, thread } from "../../db/schema";
import { ownedBy } from "../../mail/access";

export const theirs = (db: Db, userId: string) => ownedBy(db, userId, thread.mailboxId);

/** Open ones by their date, then the ones without. Closed ones stay for two weeks. */
export async function listPromises(db: Db, userId: string, mailboxId?: string, now = new Date()) {
  return db
    .select({
      id: promise.id,
      threadId: promise.threadId,
      mailboxId: thread.mailboxId,
      subject: thread.subject,
      mine: promise.mine,
      name: promise.name,
      address: promise.address,
      what: promise.what,
      quote: promise.quote,
      dueAt: promise.dueAt,
      saidAt: promise.saidAt,
      state: promise.state,
      closedBy: promise.closedBy,
    })
    .from(promise)
    .innerJoin(thread, eq(thread.id, promise.threadId))
    .where(
      and(
        theirs(db, userId),
        mailboxId ? eq(thread.mailboxId, mailboxId) : undefined,
        sql`${thread.status} not in ('trash', 'spam')`,
        or(
          eq(promise.state, "open"),
          gt(promise.saidAt, new Date(now.getTime() - 14 * 86_400_000)),
        ),
      ),
    )
    .orderBy(sql`${promise.dueAt} asc nulls last`, desc(promise.saidAt))
    .limit(300);
}
