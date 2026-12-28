import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { chatModel } from "../../ai/model";
import type { Db } from "../../db";
import {
  mailbox,
  message,
  type Person,
  preferences,
  teamCase,
  teamPresence,
  teamShare,
  thread,
} from "../../db/schema";
import type { Job } from "../jobs";
import { tell } from "../phone/tell";
import { getFeature, usersWith } from "../settings";
import { openShares, type Share } from "./history";
import { forgetInvites } from "./invite";
import { waitedSince } from "./late";
import { atWork, isAway, type Mate, mayAnswer, peopleIn } from "./people";
import type { HandRule } from "./share";
import { assign } from "./work";

const MINUTE = 60_000;
/** After this long mail is handed out, also when autopilot could not read it. */
const READING_MINUTES = 10;

type Mail = { from: Person; to: Person[]; cc: Person[]; subject: string; text: string };

/** Whether a line of the list fits an email. */
export function fits(rule: HandRule, mail: Mail) {
  const value = rule.value.toLowerCase().replace(/^@/, "");
  const same = (person: Person) => {
    const address = person.address.toLowerCase();
    return address === value || (!value.includes("@") && address.endsWith(`@${value}`));
  };
  if (rule.kind === "from") return same(mail.from);
  // Also the part before a plus or the @ alone, so "billing" fits billing@ and us+billing@.
  if (rule.kind === "to")
    return [...mail.to, ...mail.cc].some(
      (person) =>
        same(person) || person.address.toLowerCase().split("@")[0]?.split("+").includes(value),
    );
  const words = `${mail.subject}\n${mail.text}`.toLowerCase();
  return value.split(/\s+/).every((word) => words.includes(word));
}

/** Who is next: in turn, or whoever has the least open. */
async function choose(db: Db, share: Share, people: Mate[]) {
  if (share.settings.hand === "turn") {
    const all = people.map((p) => p.userId).sort();
    return all.find((id) => id > (share.lastTo ?? "")) ?? all[0] ?? null;
  }
  const open = await db
    .select({ userId: teamCase.assignedTo, count: sql<number>`count(*)::int` })
    .from(teamCase)
    .innerJoin(thread, eq(thread.id, teamCase.threadId))
    .where(
      and(
        eq(thread.mailboxId, share.mailboxId),
        eq(thread.status, "inbox"),
        ne(thread.lane, "waiting"),
      ),
    )
    .groupBy(teamCase.assignedTo);
  const load = (id: string) => open.find((o) => o.userId === id)?.count ?? 0;
  // Between people with the same number, whoever is next in turn.
  const inTurn = [...people].sort(
    (a, b) =>
      Number(a.userId <= (share.lastTo ?? "")) - Number(b.userId <= (share.lastTo ?? "")) ||
      (a.userId < b.userId ? -1 : 1),
  );
  return inTurn.sort((a, b) => load(a.userId) - load(b.userId))[0]?.userId ?? null;
}

/** Hands out new mail of one mailbox. `everything` also takes what was there before. */
async function handOutOne(db: Db, share: Share, now: Date, everything = false) {
  const { settings, box } = share;
  const people = (await peopleIn(db, [box.id])).filter(mayAnswer);
  const awake = or(isNull(thread.snoozedUntil), lte(thread.snoozedUntil, now)) as SQL;
  const waiting = await db
    .select({
      id: thread.id,
      subject: thread.subject,
      lane: thread.lane,
      lastMessageAt: thread.lastMessageAt,
      assignedTo: teamCase.assignedTo,
    })
    .from(thread)
    .leftJoin(teamCase, eq(teamCase.threadId, thread.id))
    .where(
      and(
        eq(thread.mailboxId, box.id),
        eq(thread.status, "inbox"),
        awake,
        everything
          ? and(eq(thread.lane, "reply"), isNull(teamCase.assignedTo))
          : and(
              gt(thread.lastMessageAt, share.handSince),
              or(isNull(teamCase.lookedAt), lt(teamCase.lookedAt, thread.lastMessageAt)),
            ),
        // Autopilot first, because it knows what wants an answer.
        box.autopilotOn && chatModel()
          ? or(
              sql`${thread.preparedAt} is not null`,
              lt(thread.lastMessageAt, new Date(now.getTime() - READING_MINUTES * MINUTE)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(thread.lastMessageAt))
    .limit(everything ? 200 : 20);

  let given = 0;
  for (const t of waiting) {
    const [mail] = await db
      .select({
        from: message.from,
        to: message.to,
        cc: message.cc,
        subject: message.subject,
        text: message.text,
        outgoing: message.outgoing,
        automated: message.automated,
      })
      .from(message)
      .where(eq(message.threadId, t.id))
      .orderBy(desc(message.sentAt))
      .limit(1);
    const looked = () =>
      db
        .insert(teamCase)
        .values({ threadId: t.id, lookedAt: t.lastMessageAt })
        .onConflictDoUpdate({ target: teamCase.threadId, set: { lookedAt: t.lastMessageAt } });
    const wanted =
      mail &&
      !mail.outgoing &&
      (settings.handWhat === "all" ? !mail.automated : t.lane === "reply");
    if (!wanted) {
      await looked();
      continue;
    }
    const holder = people.find((p) => p.userId === t.assignedTo);
    if (holder && !(settings.cover && isAway(holder, now))) {
      await looked();
      if ((await getFeature(db, holder.userId, "team")).settings.tellMine)
        await tell(db, holder.userId, {
          kind: "team",
          title: `${mail.from.name || mail.from.address} wrote back`,
          body: t.subject,
          url: `/mail/team/${t.id}`,
          tag: `team-${t.id}`,
        });
      continue;
    }

    const named = settings.rules.find((rule) => fits(rule, mail));
    const line = named && people.find((p) => p.userId === named.userId && !isAway(p, now));
    let to = line?.userId ?? null;
    if (!to && settings.hand !== "off") {
      const there = people.filter((p) => p.takes && atWork(p, now));
      const some =
        there.length || settings.outside === "wait"
          ? there
          : people.filter((p) => p.takes && !isAway(p, now));
      to = await choose(db, share, some);
      // Nobody is at work, so it is looked at again later.
      if (!to) continue;
      share.lastTo = to;
      await db
        .update(teamShare)
        .set({ lastTo: to })
        .where(eq(teamShare.mailboxId, share.mailboxId));
    }
    await looked();
    if (to) {
      await assign(db, {
        threadId: t.id,
        mailboxId: box.id,
        to,
        by: null,
        subject: t.subject,
        now,
      });
      given++;
      continue;
    }
    for (const person of people)
      if ((await getFeature(db, person.userId, "team")).settings.tellNobody)
        await tell(db, person.userId, {
          kind: "team",
          title: `New in ${box.label || box.address}, nobody has it yet`,
          body: t.subject,
          url: `/mail/team/${t.id}`,
          tag: `team-${t.id}`,
        });
  }
  return given;
}

/** The mailboxes of everyone who shares, each locked, so two servers never hand out the same mail. */
async function eachShare(db: Db, work: (db: Db, share: Share) => Promise<unknown>) {
  const owners = await usersWith(db, "team");
  if (!owners.length) return;
  const rows = await db
    .select({ id: teamShare.mailboxId })
    .from(teamShare)
    .innerJoin(mailbox, eq(mailbox.id, teamShare.mailboxId))
    .where(
      inArray(
        mailbox.userId,
        owners.map((o) => o.userId),
      ),
    );
  for (const { id } of rows)
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: teamShare.mailboxId })
        .from(teamShare)
        .where(eq(teamShare.mailboxId, id))
        .for("update", { skipLocked: true });
      const [share] = locked ? await openShares(tx as unknown as Db, [id]) : [];
      if (share) await work(tx as unknown as Db, share);
    });
}

export const handOut = (db: Db, now = new Date()) =>
  eachShare(db, (tx, share) => handOutOne(tx, share, now));

/** Hands out what nobody has yet, when someone who manages the mailbox asks for it. */
export async function handOutNow(db: Db, mailboxId: string, now = new Date()) {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: teamShare.mailboxId })
      .from(teamShare)
      .where(eq(teamShare.mailboxId, mailboxId))
      .for("update");
    const [share] = await openShares(tx as unknown as Db, [mailboxId]);
    return share ? handOutOne(tx as unknown as Db, share, now, true) : 0;
  });
}

/** Reminds whoever has it of mail that waited too long, and after that everyone. */
export const remind = (db: Db, now = new Date()) =>
  eachShare(db, async (tx, { settings, box, handSince }) => {
    if (!settings.remind) return;
    const [prefs] = await tx
      .select({ timeZone: preferences.timeZone })
      .from(preferences)
      .where(eq(preferences.userId, box.userId));
    const zone = prefs?.timeZone ?? "UTC";
    const since = (hours: number) => waitedSince(now, hours, settings.countWeekends, zone);
    const people = (await peopleIn(tx, [box.id])).filter(mayAnswer);
    const { lateHours, everyoneHours } = settings;
    const rows = await tx
      .select({
        id: thread.id,
        subject: thread.subject,
        lastMessageAt: thread.lastMessageAt,
        given: teamCase,
      })
      .from(thread)
      .leftJoin(teamCase, eq(teamCase.threadId, thread.id))
      .where(
        and(
          eq(thread.mailboxId, box.id),
          eq(thread.status, "inbox"),
          eq(thread.lane, "reply"),
          or(isNull(thread.snoozedUntil), lte(thread.snoozedUntil, now)),
          // Not for years of old mail on the day sharing starts.
          gt(thread.lastMessageAt, handSince),
          lte(thread.lastMessageAt, since(lateHours)),
        ),
      )
      .limit(200);
    const done = (at: Date | null | undefined, last: Date) => Boolean(at && at > last);
    const say = async (who: Mate[], t: (typeof rows)[number], title: string) => {
      for (const person of who) {
        if (isAway(person, now)) continue;
        if (!(await getFeature(tx, person.userId, "team")).settings.tellLate) continue;
        await tell(tx, person.userId, {
          kind: "team",
          title,
          body: t.subject,
          url: `/mail/team/${t.id}`,
          tag: `late-${t.id}`,
        });
      }
    };
    const everyoneSince = everyoneHours ? since(lateHours + everyoneHours) : null;
    for (const t of rows) {
      const holder = people.find((p) => p.userId === t.given?.assignedTo);
      const set: Partial<typeof teamCase.$inferInsert> = {};
      if (!done(t.given?.remindedAt, t.lastMessageAt)) {
        set.remindedAt = now;
        const long = `Waiting for more than ${lateHours} ${lateHours === 1 ? "hour" : "hours"}`;
        await say(holder ? [holder] : people, t, holder ? long : `${long}, and nobody has it`);
        // Everyone has heard it already.
        if (!holder) set.escalatedAt = now;
      } else if (
        everyoneSince &&
        t.lastMessageAt <= everyoneSince &&
        !done(t.given?.escalatedAt, t.lastMessageAt)
      ) {
        set.escalatedAt = now;
        await say(people, t, `Still waiting${holder ? `, ${holder.name} has it` : ""}`);
      }
      if (Object.keys(set).length)
        await tx
          .insert(teamCase)
          .values({ threadId: t.id, ...set })
          .onConflictDoUpdate({ target: teamCase.threadId, set });
    }
  });

async function tidy(db: Db, now = new Date()) {
  await db.delete(teamPresence).where(lt(teamPresence.at, new Date(now.getTime() - 10 * MINUTE)));
  await forgetInvites(db, now);
}

export const handJobs: Job[] = [
  { name: "Handing out shared mail", run: (db) => handOut(db), rest: 10_000 },
  { name: "Reminding of shared mail", run: (db) => remind(db), rest: 60_000 },
  { name: "Tidying up shared mail", run: (db) => tidy(db), rest: 3_600_000 },
];
