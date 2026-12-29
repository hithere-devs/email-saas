import { and, desc, eq, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { mailbox, message, preferences, teamCase, teamEvent, thread } from "../../db/schema";
import { rowFor } from "../../mail/threads";
import { type CaseState, stateOf } from "./history";
import { lateSince } from "./late";
import { teams } from "./people";
import type { teamTabs } from "./settings";

const PAGE = 50;
const DAY = 86_400_000;
export type TeamTab = Exclude<(typeof teamTabs)[number], "approvals">;

const states: Record<CaseState, SQL> = {
  open: sql`("thread"."status" = 'inbox' and "thread"."lane" <> 'waiting')`,
  waiting: sql`("thread"."status" = 'inbox' and "thread"."lane" = 'waiting')`,
  closed: sql`"thread"."status" = 'done'`,
};
const awake = () => or(isNull(thread.snoozedUntil), lte(thread.snoozedUntil, new Date()));
const namesMe = (userId: string) => sql`exists (
  select 1 from team_note n where n.thread_id = "thread"."id"
    and ${userId} = any(n.mentions) and not ${userId} = any(n.seen_by)
)`;

/** What has waited too long, by the rule of each mailbox and on the clock of its owner. */
async function lateIn(db: Db, open: Awaited<ReturnType<typeof teams>>, now: Date) {
  if (!open.length) return sql`false`;
  const zones = await db
    .select({ userId: preferences.userId, timeZone: preferences.timeZone })
    .from(preferences)
    .where(
      inArray(
        preferences.userId,
        open.map(({ box }) => box.userId),
      ),
    );
  const parts = open.map(({ box, share }) => {
    const zone = zones.find((z) => z.userId === box.userId)?.timeZone ?? "UTC";
    return and(
      eq(thread.mailboxId, box.id),
      lte(thread.lastMessageAt, lateSince(share, zone, now)),
    );
  });
  return and(eq(thread.status, "inbox"), eq(thread.lane, "reply"), awake(), or(...parts)) as SQL;
}

/** Conversations of shared mailboxes, by who has them. */
export async function listTeam(
  db: Db,
  userId: string,
  {
    tab,
    state = "open",
    person,
    mailboxId,
    cursor,
    now = new Date(),
  }: {
    tab: TeamTab;
    state?: CaseState;
    /** Only what this person has. */
    person?: string;
    mailboxId?: string;
    cursor?: { at: Date; id: string } | null;
    now?: Date;
  },
) {
  const open = (await teams(db, userId)).filter(({ box }) => !mailboxId || box.id === mailboxId);
  if (!open.length) return { threads: [], nextCursor: null };
  const late = await lateIn(db, open, now);
  const inTab: Record<TeamTab, SQL | undefined> = {
    mine: and(eq(teamCase.assignedTo, userId), states[state]),
    // Mail that wants nothing needs nobody, or newsletters would fill the list.
    nobody: and(isNull(teamCase.assignedTo), eq(thread.lane, "reply"), states.open, awake()),
    all: and(
      states[state],
      state === "open"
        ? or(sql`${teamCase.assignedTo} is not null`, and(eq(thread.lane, "reply"), awake()))
        : undefined,
    ),
    late,
    mentions: namesMe(userId),
  };
  const rows = await db
    .select({ ...rowFor(userId), late: sql<boolean>`coalesce(${late}, false)` })
    .from(thread)
    .leftJoin(teamCase, eq(teamCase.threadId, thread.id))
    .where(
      and(
        inArray(
          thread.mailboxId,
          open.map(({ box }) => box.id),
        ),
        sql`${thread.status} not in ('trash', 'spam')`,
        inTab[tab],
        person ? eq(teamCase.assignedTo, person) : undefined,
        cursor
          ? sql`(${thread.lastMessageAt}, ${thread.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(thread.lastMessageAt), desc(thread.id))
    .limit(PAGE + 1);
  const threads = rows.slice(0, PAGE).map((row) => ({ ...row, state: stateOf(row) }));
  const last = threads.at(-1);
  return {
    threads,
    nextCursor: rows.length > PAGE && last ? { at: last.lastMessageAt, id: last.id } : null,
  };
}

/** The numbers next to each tab, and for each person what they have and how fast they answer. */
export async function teamNumbers(
  db: Db,
  userId: string,
  { mailboxId, now = new Date() }: { mailboxId?: string; now?: Date } = {},
) {
  const all = await teams(db, userId);
  const open = all.filter(({ box }) => !mailboxId || box.id === mailboxId);
  const ids = open.map(({ box }) => box.id);
  const count = (where: SQL | undefined) =>
    sql<number>`(count(*) filter (where ${where ?? sql`false`}))::int`;
  const late = await lateIn(db, open, now);
  const [[tabs], loads, answers] = ids.length
    ? await Promise.all([
        db
          .select({
            mine: count(and(eq(teamCase.assignedTo, userId), states.open)),
            nobody: count(
              and(isNull(teamCase.assignedTo), eq(thread.lane, "reply"), states.open, awake()),
            ),
            late: count(late),
            mentions: count(namesMe(userId)),
          })
          .from(thread)
          .leftJoin(teamCase, eq(teamCase.threadId, thread.id))
          .where(inArray(thread.mailboxId, ids)),
        db
          .select({
            userId: teamCase.assignedTo,
            open: count(states.open),
            waiting: count(states.waiting),
            late: count(late),
          })
          .from(teamCase)
          .innerJoin(thread, eq(thread.id, teamCase.threadId))
          .where(inArray(thread.mailboxId, ids))
          .groupBy(teamCase.assignedTo),
        // From the last mail that came in to the answer, in the middle of all of them, because one
        // answer after a holiday says nothing about the rest.
        db
          .select({
            userId: teamEvent.userId,
            answered: sql<number>`count(*)::int`,
            minutes: sql<number | null>`(percentile_cont(0.5) within group (order by extract(
              epoch from ${message.sentAt} - (
                select max(i.sent_at) from message i
                where i.thread_id = ${message.threadId} and not i.outgoing and i.sent_at < ${message.sentAt}
              )
            )) / 60)::float`,
          })
          .from(teamEvent)
          .innerJoin(message, eq(message.id, teamEvent.messageId))
          .innerJoin(thread, eq(thread.id, message.threadId))
          .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
          .where(
            and(
              eq(teamEvent.deed, "answered"),
              inArray(thread.mailboxId, ids),
              sql`${teamEvent.createdAt} > ${new Date(now.getTime() - 30 * DAY).toISOString()}::timestamptz`,
            ),
          )
          .groupBy(teamEvent.userId),
      ])
    : [[], [], []];
  // One line for each person, also when they work in several of the mailboxes.
  const people = new Map<string, { id: string; name: string; awayUntil: Date | null }>();
  for (const { people: some } of open)
    for (const { userId: id, name, awayUntil } of some)
      if (!people.has(id))
        people.set(id, { id, name, awayUntil: awayUntil && awayUntil > now ? awayUntil : null });
  return {
    tabs: tabs ?? { mine: 0, nobody: 0, late: 0, mentions: 0 },
    mailboxes: all.map(({ box, right }) => ({ id: box.id, label: box.label, right })),
    people: [...people.values()].map((person) => {
      const load = loads.find((l) => l.userId === person.id);
      const speed = answers.find((a) => a.userId === person.id);
      return {
        ...person,
        me: person.id === userId,
        open: load?.open ?? 0,
        waiting: load?.waiting ?? 0,
        late: load?.late ?? 0,
        answered: speed?.answered ?? 0,
        minutes: speed?.minutes ?? null,
      };
    }),
  };
}
