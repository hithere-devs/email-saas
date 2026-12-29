import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { createGuardedFetch } from "guarded-fetch";
import type { Db } from "../db";
import { leftList, mailbox, message, thread, type Unsubscribe } from "../db/schema";
import { may } from "./access";
import { textToHtml } from "./html";
import { serviceFor } from "./providers";
import { withDone } from "./threads";

/* Senders of newsletters and offers in one list, and a way to leave many of them at once. */

const DAY = 86_400_000;
const address = sql<string>`lower(${message.from} ->> 'address')`;
/** Everything of theirs that can be left. Only where the person may write from. */
const lists = (userId: string, mailboxId?: string) =>
  and(
    may(userId, "answer", thread.mailboxId),
    mailboxId ? eq(thread.mailboxId, mailboxId) : undefined,
    eq(message.outgoing, false),
    sql`${thread.status} not in ('spam', 'trash')`,
    sql`(${message.unsubscribeUrl} is not null or ${message.unsubscribe} ->> 'mail' is not null)`,
  );

/** Who writes to the person again and again, the ones they never open first. */
export async function listNewsletters(
  db: Db,
  userId: string,
  mailboxId?: string,
  now = new Date(),
) {
  const rows = await db
    .select({
      address,
      mailboxId: thread.mailboxId,
      name: sql<string>`(array_agg(${message.from} ->> 'name' order by ${message.sentAt} desc))[1]`,
      mails: sql<number>`count(*)::int`,
      recent: sql<number>`(count(*) filter (where ${message.sentAt} > ${new Date(now.getTime() - 30 * DAY).toISOString()}::timestamptz))::int`,
      unread: sql<number>`(count(distinct ${thread.id}) filter (where ${thread.unread}))::int`,
      conversations: sql<number>`count(distinct ${thread.id})::int`,
      open: sql<number>`(count(distinct ${thread.id}) filter (where ${thread.status} = 'inbox'))::int`,
      last: sql<Date>`max(${message.sentAt})`.mapWith((value) => new Date(value)),
      threadId: sql<string>`(array_agg(${thread.id} order by ${message.sentAt} desc))[1]`,
      subject: sql<string>`(array_agg(${message.subject} order by ${message.sentAt} desc))[1]`,
    })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        lists(userId, mailboxId),
        sql`not exists (select 1 from left_list l where l.mailbox_id = ${thread.mailboxId}
          and l.address = ${address} and l.state <> 'failed')`,
      ),
    )
    .groupBy(address, thread.mailboxId)
    .orderBy(sql`count(*) desc`, asc(address))
    .limit(300);
  return rows;
}

export const listLeft = (db: Db, userId: string) =>
  db
    .select()
    .from(leftList)
    .where(eq(leftList.userId, userId))
    .orderBy(desc(leftList.at))
    .limit(200);

export type Old = "keep" | "done" | "trash";
/** Notes which lists to leave, and clears what is here of them. The rest happens in the background. */
export async function leaveLists(
  db: Db,
  userId: string,
  senders: { address: string; mailboxId: string; name?: string }[],
  old: Old,
) {
  const allowed = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(
      and(
        inArray(
          mailbox.id,
          senders.map((s) => s.mailboxId),
        ),
        may(userId, "answer", mailbox.id),
      ),
    );
  const mine = senders
    .filter((s) => allowed.some((box) => box.id === s.mailboxId))
    .map((s) => ({ ...s, address: s.address.trim().toLowerCase() }));
  if (!mine.length) return { left: 0, moved: [] };
  await db
    .insert(leftList)
    .values(
      mine.map((s) => ({
        userId,
        mailboxId: s.mailboxId,
        address: s.address,
        name: s.name ?? "",
        state: "waiting" as const,
      })),
    )
    .onConflictDoUpdate({
      target: [leftList.mailboxId, leftList.address],
      set: { state: "waiting", at: new Date(), since: 0, url: null },
    });
  const moved: { id: string; status: "inbox" | "done"; unread: boolean }[] = [];
  if (old !== "keep")
    for (const s of mine) {
      // Only what they sent and nobody answered.
      const theirs = await db
        .select({ id: thread.id, status: thread.status, unread: thread.unread })
        .from(thread)
        .where(
          and(
            eq(thread.mailboxId, s.mailboxId),
            eq(thread.hasOutgoing, false),
            inArray(thread.status, old === "trash" ? ["inbox", "done"] : ["inbox"]),
            sql`lower(${thread.people} -> 0 ->> 'address') = ${s.address}`,
            sql`exists (select 1 from message m where m.thread_id = ${thread.id}
              and (m.unsubscribe_url is not null or m.unsubscribe ->> 'mail' is not null))`,
          ),
        );
      if (!theirs.length) continue;
      await db
        .update(thread)
        .set(withDone({ status: old }))
        .where(
          inArray(
            thread.id,
            theirs.map((t) => t.id),
          ),
        );
      moved.push(...(theirs as typeof moved));
    }
  return { left: mine.length, moved };
}

export type Post = (url: string) => Promise<number>;
/** The address comes from an email, so it may never lead back into this server's own network. */
const post: Post = async (url) => {
  const fetch = createGuardedFetch({ trustedOrigins: [] });
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    return response.status;
  } finally {
    await fetch.close();
  }
};

/** Reads an address like mailto:leave@x.example?subject=stop. Copies to others are never made. */
export function readMailto(link: string) {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.protocol !== "mailto:") return null;
  const to = decodeURIComponent(url.pathname).trim();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to)) return null;
  const given = (name: string) =>
    (url.searchParams.get(name) ?? "")
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 500);
  return { to, subject: given("subject") || "Unsubscribe", text: given("body") || "Unsubscribe" };
}

/** Tells the next sender to stop. Returns false when none is waiting. */
export async function leaveNext(
  db: Db,
  { ask = post, connect = serviceFor }: { ask?: Post; connect?: typeof serviceFor } = {},
) {
  const next = db
    .select({ id: leftList.id })
    .from(leftList)
    .where(eq(leftList.state, "waiting"))
    .orderBy(asc(leftList.at))
    .limit(1)
    .for("update", { skipLocked: true });
  // Marked first, so a crash never asks the same sender again and again.
  const [row] = await db
    .update(leftList)
    .set({ state: "failed" })
    .where(inArray(leftList.id, next))
    .returning();
  if (!row) return false;
  const [last] = await db
    .select({
      url: message.unsubscribeUrl,
      ways: message.unsubscribe,
      externalId: message.externalId,
      box: mailbox,
    })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        eq(thread.mailboxId, row.mailboxId),
        eq(message.outgoing, false),
        sql`${address} = ${row.address}`,
        sql`(${message.unsubscribeUrl} is not null or ${message.unsubscribe} ->> 'mail' is not null)`,
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(1);
  const save = async (set: Partial<typeof leftList.$inferInsert>) => {
    await db.update(leftList).set(set).where(eq(leftList.id, row.id));
    return true;
  };
  if (!last) return true;
  let ways: Unsubscribe | null = last.ways;
  let url = last.url;
  try {
    const service = await connect(last.box);
    // Mail from before this was noted: read it once more.
    if (!ways && service && last.externalId) {
      const again = await service.read(last.externalId);
      ways = again?.unsubscribe ?? null;
      url = again?.unsubscribeUrl ?? url;
    }
    if (last.box.provider === "sample") return await save({ state: "asked" });
    if (ways?.oneClick && url) {
      const status = await ask(url);
      if (status >= 200 && status < 400) return await save({ state: "asked" });
    }
    const mail = ways?.mail ? readMailto(ways.mail) : null;
    if (mail && service) {
      const { name, address: own } = last.box;
      await service.send({
        from: { name, address: own },
        to: [{ name: "", address: mail.to }],
        cc: [],
        bcc: [],
        subject: mail.subject,
        html: textToHtml(mail.text),
        text: mail.text,
      });
      return await save({ state: "asked" });
    }
  } catch (error) {
    console.error("A newsletter could not be left:", error);
  }
  // Only their own page can do it, so the person gets the link.
  if (url) await save({ state: "page", url });
  return true;
}

/** Counts mail that still comes from senders who were asked to stop some days ago. */
export const countAfterLeaving = (db: Db, now = new Date()) =>
  db
    .update(leftList)
    .set({
      since: sql`(select count(*)::int from message m join thread t on t.id = m.thread_id
        where t.mailbox_id = ${leftList}.mailbox_id and lower(m."from" ->> 'address') = ${leftList}.address
          and not m.outgoing and m.sent_at > ${leftList}.at + interval '3 days')`,
    })
    .where(
      and(
        eq(leftList.state, "asked"),
        lt(leftList.at, new Date(now.getTime() - 3 * DAY)),
        sql`${leftList.at} > ${new Date(now.getTime() - 90 * DAY).toISOString()}::timestamptz`,
      ),
    );
