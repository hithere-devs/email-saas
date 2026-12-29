import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import { message, thread, tracking } from "../db/schema";
import { inView } from "./access";

const PAGE = 50;
const DAY = 86_400_000;
/** Reports of a failure mostly come within seconds. After this long, no news is good news. */
const SETTLED_MINUTES = 3;

export const sentFilters = ["all", "unopened", "opened", "clicked", "answered", "failed"] as const;
export type SentFilter = (typeof sentFilters)[number];
export type SentState =
  "failed" | "delayed" | "answered" | "clicked" | "opened" | "delivered" | "sent";

// Names are written out because Drizzle drops table names inside parts written as SQL.
const failed = sql`"message"."delivery" @> '[{"state":"failed"}]'::jsonb`;
const delayed = sql`"message"."delivery" @> '[{"state":"delayed"}]'::jsonb`;
/** A person wrote back later in the same conversation. Notices from programs do not count. */
const answeredAt = sql<string | null>`(
  select min(r.sent_at) from message r
  where r.thread_id = "message"."thread_id" and not r.outgoing and not r.automated
    and r.sent_at > "message"."sent_at"
)`;
const opened = sql`coalesce("tracking"."opens", 0) > 0`;
const clicked = sql`"tracking"."last_clicked_at" is not null`;

const only: Record<SentFilter, SQL | undefined> = {
  all: undefined,
  // Only mail that could have told, so an empty result means something.
  unopened: sql`"tracking"."token" is not null and not ${opened} and not (${clicked}) and "tracking"."auto_loaded_at" is null and ${answeredAt} is null and not ${failed}`,
  opened: sql`(${opened} or ${clicked})`,
  clicked,
  answered: sql`${answeredAt} is not null`,
  failed,
};

/** Every email that was sent, newest first, with what is known about it. */
export async function listSent(
  db: Db,
  userId: string,
  {
    mailboxId,
    filter = "all",
    cursor,
    taskId,
    now = new Date(),
  }: {
    mailboxId?: string;
    /** Only what a task of the agent sent. */
    taskId?: string;
    filter?: SentFilter;
    cursor?: { at: Date; id: string } | null;
    now?: Date;
  } = {},
) {
  const rows = await db
    .select({
      id: message.id,
      threadId: message.threadId,
      mailboxId: thread.mailboxId,
      subject: message.subject,
      to: message.to,
      cc: message.cc,
      sentAt: message.sentAt,
      delivery: message.delivery,
      tracked: sql<boolean>`"tracking"."token" is not null`,
      opens: sql<number>`coalesce(${tracking.opens}, 0)::int`,
      lastOpenedAt: tracking.lastOpenedAt,
      lastClickedAt: tracking.lastClickedAt,
      autoLoadedAt: tracking.autoLoadedAt,
      answeredAt: answeredAt.mapWith((value) => (value ? new Date(value) : null)),
    })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .leftJoin(tracking, eq(tracking.messageId, message.id))
    .where(
      and(
        inView(db, userId, mailboxId, thread.mailboxId),
        eq(message.outgoing, true),
        sql`${thread.status} not in ('trash', 'spam')`,
        only[filter],
        taskId
          ? sql`exists (select 1 from outgoing o where o.task_id = ${taskId} and o.status = 'sent' and o.thread_id = "message"."thread_id")`
          : undefined,
        cursor
          ? sql`(${message.sentAt}, ${message.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(message.sentAt), desc(message.id))
    .limit(PAGE + 1);
  const mails = rows.slice(0, PAGE).map((row) => ({ ...row, state: stateOf(row, now) }));
  const last = mails.at(-1);
  return {
    mails,
    nextCursor: rows.length > PAGE && last ? { at: last.sentAt, id: last.id } : null,
  };
}

/** A failure needs action, so it comes first. After that the strongest thing that is known. */
export function stateOf(
  row: {
    sentAt: Date;
    delivery: { state: string }[];
    opens: number;
    lastClickedAt: Date | null;
    answeredAt: Date | null;
  },
  now = new Date(),
): SentState {
  if (row.delivery.some((d) => d.state === "failed")) return "failed";
  if (row.answeredAt) return "answered";
  if (row.lastClickedAt) return "clicked";
  if (row.opens > 0) return "opened";
  if (row.delivery.some((d) => d.state === "delayed")) return "delayed";
  return now.getTime() - row.sentAt.getTime() > SETTLED_MINUTES * 60_000 ? "delivered" : "sent";
}

/** The last 30 days in numbers. */
export async function countSent(db: Db, userId: string, mailboxId?: string, now = new Date()) {
  const count = (where: SQL) => sql<number>`(count(*) filter (where ${where}))::int`;
  const [found] = await db
    .select({
      sent: sql<number>`count(*)::int`,
      tracked: count(sql`"tracking"."token" is not null`),
      opened: count(only.opened as SQL),
      clicked: count(clicked),
      answered: count(only.answered as SQL),
      failed: count(failed),
      delayed: count(delayed),
    })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .leftJoin(tracking, eq(tracking.messageId, message.id))
    .where(
      and(
        inView(db, userId, mailboxId, thread.mailboxId),
        eq(message.outgoing, true),
        sql`${thread.status} not in ('trash', 'spam')`,
        sql`${message.sentAt} > ${new Date(now.getTime() - 30 * DAY).toISOString()}::timestamptz`,
      ),
    );
  return (
    found ?? { sent: 0, tracked: 0, opened: 0, clicked: 0, answered: 0, failed: 0, delayed: 0 }
  );
}
