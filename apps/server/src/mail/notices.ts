import { and, desc, eq, gt, isNull, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import { type NoticeState, type Person, thread } from "../db/schema";
import { inView, may } from "./access";

export type Notice = {
  threadId: string;
  mailboxId: string;
  text: string;
  until: Date | null;
  from: Person;
  lastMessageAt: Date;
};

const DAY = 86_400_000;
const AT_ONCE = 3;

/**
 * Mail that matters without needing an answer. New ones show at the top of Today, a few at a time.
 * Ones put aside stay on the shelf until they are removed, or the day after their date has passed.
 */
export async function getNotices(db: Db, userId: string, mailboxId?: string, now = new Date()) {
  const list = async (state: NoticeState, limit: number, extra?: SQL): Promise<Notice[]> => {
    const rows = await db
      .select({
        threadId: thread.id,
        mailboxId: thread.mailboxId,
        text: thread.notice,
        until: thread.noticeUntil,
        people: thread.people,
        lastMessageAt: thread.lastMessageAt,
      })
      .from(thread)
      .where(
        and(
          inView(db, userId, mailboxId, thread.mailboxId),
          // Putting one aside puts it aside for everyone, so it is for those who may do that.
          may(userId, "answer", thread.mailboxId),
          eq(thread.noticeState, state),
          notInArray(thread.status, ["trash", "spam"]),
          or(isNull(thread.noticeUntil), gt(thread.noticeUntil, new Date(now.getTime() - DAY))),
          extra,
        ),
      )
      .orderBy(sql`${thread.noticeUntil} asc nulls last`, desc(thread.lastMessageAt))
      .limit(limit);
    return rows.flatMap(({ people, text, ...row }) =>
      text ? [{ ...row, text, from: people[0] ?? { name: "", address: "" } }] : [],
    );
  };
  // News without a date stops being news after a week.
  const stillNews = or(
    gt(thread.noticeUntil, now),
    gt(thread.lastMessageAt, new Date(now.getTime() - 7 * DAY)),
  );
  const [notices, shelf] = await Promise.all([list("new", AT_ONCE, stillNews), list("shelf", 50)]);
  return { notices, shelf };
}

export async function setNotice(db: Db, userId: string, threadId: string, state: NoticeState) {
  const [saved] = await db
    .update(thread)
    .set({ noticeState: state })
    .where(
      and(
        eq(thread.id, threadId),
        may(userId, "answer", thread.mailboxId),
        sql`${thread.notice} is not null`,
      ),
    )
    .returning({ id: thread.id });
  return Boolean(saved);
}
