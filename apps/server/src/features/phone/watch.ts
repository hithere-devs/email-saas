import { and, eq, gt, inArray, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { localTime } from "../../ai/clock";
import { chatModel } from "../../ai/model";
import type { Db } from "../../db";
import {
  agentTask,
  mailbox,
  message,
  pushDevice,
  pushTold,
  thread,
  tracking,
  trackingEvent,
} from "../../db/schema";
import { inView, ownedBy } from "../../mail/access";
import { getPreferences } from "../../mail/preferences";
import { forMe, getToday } from "../../mail/today";
import { usersWith } from "../settings";
import type { PhoneSettings } from "./settings";
import { deliver, isQuiet, type News, type Tools, tell, tellHeld } from "./tell";

const HOUR = 3_600_000;
const MANY = 3;
const nameOf = (p: { name: string; address: string } | undefined) =>
  p?.name || p?.address || "Someone";
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const cut = (text: string) => (text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text);

/** Keeps only what was not told before, and remembers it, so a restart never repeats anything. */
async function unheard<T extends { key: string }>(db: Db, userId: string, found: T[]) {
  if (!found.length) return [];
  const fresh = await db
    .insert(pushTold)
    .values(found.map(({ key }) => ({ userId, key })))
    .onConflictDoNothing()
    .returning({ key: pushTold.key });
  const keys = new Set(fresh.map((row) => row.key));
  return found.filter((item) => keys.has(item.key));
}

async function newMail(db: Db, userId: string, s: PhoneSettings, since: Date, reading: boolean) {
  if (s.mail === "off") return [];
  const wroteTo = sql`exists (
    select 1 from ${message} m join ${thread} t on t.id = m.thread_id
    where t.mailbox_id = ${thread.mailboxId} and m.outgoing and not m.away
      and m."to" @> jsonb_build_array(jsonb_build_object('address', ${thread.people} -> 0 ->> 'address'))
  )`;
  const which: Record<Exclude<PhoneSettings["mail"], "off">, SQL | undefined> = {
    needs: eq(thread.lane, "reply"),
    known: or(eq(thread.lane, "reply"), and(ne(thread.lane, "rest"), wroteTo)),
    most: ne(thread.lane, "rest"),
    every: undefined,
  };
  const rows = await db
    .select({
      id: thread.id,
      mailboxId: thread.mailboxId,
      ask: thread.ask,
      subject: thread.subject,
      summary: thread.summary,
      snippet: thread.snippet,
      people: thread.people,
      at: thread.lastMessageAt,
      notice: thread.notice,
    })
    .from(thread)
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        inView(db, userId, undefined, thread.mailboxId),
        // Shared mail that someone else has is theirs to hear about.
        await forMe(db, userId),
        eq(thread.status, "inbox"),
        eq(thread.unread, true),
        gt(thread.lastMessageAt, since),
        which[s.mail],
        // The simple rules take some notices for questions, so the AI has a look first. When it
        // does not get to it in a few minutes, the mail is told about anyway.
        reading
          ? or(
              sql`${thread.preparedAt} is not null`,
              eq(mailbox.autopilotOn, false),
              lt(thread.lastMessageAt, new Date(Date.now() - 5 * 60_000)),
            )
          : undefined,
      ),
    )
    .orderBy(thread.lastMessageAt)
    .limit(50);
  return rows
    .filter((row) => !row.notice || !s.notices)
    .map((row) => ({ ...row, key: `mail:${row.id}:${row.at.getTime()}` }));
}

async function tellMail(
  db: Db,
  userId: string,
  mail: Awaited<ReturnType<typeof newMail>>,
  tools: Tools,
) {
  if (mail.length > MANY) {
    const people = [...new Set(mail.map((m) => nameOf(m.people[0])))];
    return tell(
      db,
      userId,
      {
        kind: "mail",
        title: `${mail.length} new emails`,
        body: cut(people.join(", ")),
        url: "/mail/today",
        tag: "mail",
      },
      tools,
    );
  }
  for (const m of mail)
    await tell(
      db,
      userId,
      {
        kind: "mail",
        title: m.ask ?? m.subject,
        body: cut(`${nameOf(m.people[0])}: ${m.ask ? m.subject : (m.summary ?? m.snippet)}`),
        url: `/mail/${m.ask ? "reply" : "today"}/${m.id}`,
        tag: `mail-${m.id}`,
        threadId: m.id,
        mailboxId: m.mailboxId,
        from: m.people[0],
      },
      tools,
    );
}

async function newNotices(db: Db, userId: string, since: Date) {
  const rows = await db
    .select({
      id: thread.id,
      mailboxId: thread.mailboxId,
      text: thread.notice,
      people: thread.people,
      at: thread.lastMessageAt,
    })
    .from(thread)
    .where(
      and(
        inView(db, userId, undefined, thread.mailboxId),
        await forMe(db, userId),
        eq(thread.noticeState, "new"),
        gt(thread.lastMessageAt, since),
      ),
    )
    .limit(20);
  return rows.map((row) => ({
    key: `notice:${row.id}:${row.at.getTime()}`,
    news: {
      kind: "notice",
      title: row.text ?? "",
      body: nameOf(row.people[0]),
      url: `/mail/today/${row.id}`,
      tag: `mail-${row.id}`,
      threadId: row.id,
      mailboxId: row.mailboxId,
      from: row.people[0],
    } satisfies News,
  }));
}

async function newOpens(db: Db, userId: string, s: PhoneSettings, since: Date) {
  const rows = await db
    .select({
      id: trackingEvent.id,
      kind: trackingEvent.kind,
      messageId: message.id,
      threadId: thread.id,
      mailboxId: thread.mailboxId,
      subject: message.subject,
      to: message.to,
    })
    .from(trackingEvent)
    .innerJoin(tracking, eq(tracking.token, trackingEvent.token))
    .innerJoin(message, eq(message.id, tracking.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(and(ownedBy(db, userId, thread.mailboxId), gt(trackingEvent.at, since)))
    .orderBy(trackingEvent.id)
    .limit(50);
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    const key = `${row.kind}:${s.opened === "all" ? row.id : row.messageId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const who = row.to.length > 1 ? `Someone of ${row.to.length} people` : nameOf(row.to[0]);
    return [
      {
        key,
        news: {
          kind: "opened",
          title: `${who} ${row.kind === "click" ? "clicked a link" : "opened your email"}`,
          body: row.subject,
          url: `/mail/sent/${row.threadId}`,
          tag: `opened-${row.messageId}`,
          mailboxId: row.mailboxId,
        } satisfies News,
      },
    ];
  });
}

async function newTasks(db: Db, userId: string, since: Date) {
  const rows = await db
    .select({
      id: agentTask.id,
      title: agentTask.title,
      status: agentTask.status,
      at: agentTask.updatedAt,
    })
    .from(agentTask)
    .where(
      and(
        eq(agentTask.userId, userId),
        inArray(agentTask.status, ["asking", "done", "failed"]),
        gt(agentTask.updatedAt, since),
      ),
    )
    .limit(20);
  const says = { asking: "Needs you", done: "Finished", failed: "Did not finish" };
  return rows.map((row) => ({
    key: `agent:${row.id}:${row.status}:${row.at.getTime()}`,
    news: {
      kind: "agent",
      title: `${says[row.status as keyof typeof says]}: ${row.title}`,
      body: row.status === "asking" ? "It waits for your answer" : "Tap to see it",
      url: `/mail/tasks?task=${row.id}`,
      tag: `agent-${row.id}`,
    } satisfies News,
  }));
}

/** The whole day in one notification, once each morning. */
async function overview(db: Db, userId: string, s: PhoneSettings, tools: Tools, reading: boolean) {
  const now = tools.now ?? new Date();
  const { timeZone } = await getPreferences(db, userId);
  const [day = "", clock = ""] = localTime(now, timeZone).split(" ");
  if (!s.overview || Number(clock.slice(0, 2)) !== s.overviewAt) return;
  // Weekends that were chosen to be quiet stay quiet. The chosen hour itself wins over the night.
  if (isQuiet({ ...s, quiet: false }, timeZone, now)) return;
  const [fresh] = await unheard(db, userId, [{ key: `overview:${day}` }]);
  if (!fresh) return;
  const { decisions, followUps, skim } = await getToday(db, userId, { reading });
  const pressing = decisions.filter(
    (d) => d.dueAt && localTime(d.dueAt, timeZone).slice(0, 10) <= day,
  ).length;
  const parts = [
    pressing && `${pressing} due today`,
    followUps.length && plural(followUps.length, "follow-up"),
    skim.length && `${skim.length} to skim`,
  ].filter(Boolean);
  await deliver(
    db,
    userId,
    {
      title: decisions.length
        ? `${plural(decisions.length, "thing")} ${decisions.length === 1 ? "needs" : "need"} you today`
        : "Nothing needs you today",
      body: parts.join(", ") || "Have a good day",
      url: "/mail/today",
      tag: "overview",
    },
    tools,
  );
}

/** Looks for news for everyone who has a phone connected. */
export async function watch(db: Db, tools: Tools & { reading?: boolean } = {}) {
  const now = tools.now ?? new Date();
  const reading = tools.reading ?? Boolean(chatModel());
  for (const { userId, settings: s } of await usersWith(db, "phone")) {
    const [first] = await db
      .select({ at: sql<string | null>`min(${pushDevice.createdAt})` })
      .from(pushDevice)
      .where(eq(pushDevice.userId, userId));
    if (!first?.at) continue;
    // Connecting a phone is not followed by everything that came before.
    const since = (hours: number) =>
      new Date(Math.max(now.getTime() - hours * HOUR, new Date(first.at as string).getTime()));
    await tellHeld(db, userId, s, tools);
    await overview(db, userId, s, tools, reading);
    await tellMail(
      db,
      userId,
      await unheard(db, userId, await newMail(db, userId, s, since(6), reading)),
      tools,
    );
    const others = [
      ...(s.notices ? await newNotices(db, userId, since(6)) : []),
      ...(s.opened === "off" ? [] : await newOpens(db, userId, s, since(1))),
      ...(s.agent ? await newTasks(db, userId, since(1)) : []),
    ];
    for (const { news } of await unheard(db, userId, others)) await tell(db, userId, news, tools);
  }
  await db.delete(pushTold).where(lt(pushTold.at, new Date(now.getTime() - 14 * 24 * HOUR)));
}
