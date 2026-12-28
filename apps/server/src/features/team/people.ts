import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { localTime } from "../../ai/clock";
import type { Db } from "../../db";
import {
  type Hours,
  outgoing,
  preferences,
  type Role,
  teamApproval,
  teamCase,
  teamMember,
  teamPresence,
  user,
} from "../../db/schema";
import { boxesFor, findMailbox } from "../../mail/access";

/** Everyone who works in these mailboxes, the owner first. */
export async function peopleIn(db: Db, mailboxIds: string[]) {
  if (!mailboxIds.length) return [];
  const rows = await db
    .select({ member: teamMember, name: user.name, email: user.email, zone: preferences.timeZone })
    .from(teamMember)
    .innerJoin(user, eq(user.id, teamMember.userId))
    .leftJoin(preferences, eq(preferences.userId, teamMember.userId))
    .where(inArray(teamMember.mailboxId, mailboxIds))
    .orderBy(sql`${teamMember.role} <> 'own'`, asc(teamMember.joinedAt), asc(user.name));
  return rows.map(({ member, name, email, zone }) => ({
    ...member,
    name: member.name || name || email,
    ownName: member.name,
    email,
    timeZone: zone ?? "UTC",
  }));
}
export type Mate = Awaited<ReturnType<typeof peopleIn>>[number];

export const isAway = (mate: Pick<Mate, "awayUntil">, now: Date) =>
  Boolean(mate.awayUntil && mate.awayUntil > now);
export function atWork(mate: Pick<Mate, "awayUntil" | "hours" | "timeZone">, now: Date) {
  if (isAway(mate, now)) return false;
  if (!mate.hours) return true;
  const { days, from, to } = mate.hours;
  const [date = "", time = ""] = localTime(now, mate.timeZone).split(" ");
  const hour = Number(time.slice(0, 2));
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return days.includes(day) && hour >= from && hour < to;
}
export const mayAnswer = (mate: Pick<Mate, "role">) => mate.role !== "read";

export async function updateMate(
  db: Db,
  userId: string,
  mailboxId: string,
  mateId: string,
  patch: { role?: Role; takes?: boolean },
) {
  if (!(await findMailbox(db, userId, mailboxId, "manage"))) return false;
  const [saved] = await db
    .update(teamMember)
    .set(patch)
    .where(
      and(
        eq(teamMember.mailboxId, mailboxId),
        eq(teamMember.userId, mateId),
        // There is one owner, and nobody can make that anyone else.
        patch.role ? sql`${teamMember.role} <> 'own'` : undefined,
      ),
    )
    .returning({ id: teamMember.userId });
  if (saved && patch.role === "read") await letGo(db, mailboxId, mateId);
  return Boolean(saved);
}

/** What each person decides about themselves in a mailbox. */
export async function updateMyself(
  db: Db,
  userId: string,
  mailboxId: string,
  patch: {
    name?: string;
    signature?: string;
    takes?: boolean;
    hours?: Hours | null;
    awayUntil?: Date | null;
    inCombined?: boolean;
  },
) {
  if (!(await findMailbox(db, userId, mailboxId, "read"))) return false;
  const [saved] = await db
    .update(teamMember)
    .set(patch)
    .where(and(eq(teamMember.mailboxId, mailboxId), eq(teamMember.userId, userId)))
    .returning({ id: teamMember.userId });
  return Boolean(saved);
}

/** Takes someone out. They can also leave by themselves. The owner always stays. */
export async function removeMate(db: Db, userId: string, mailboxId: string, mateId: string) {
  const right = mateId === userId ? "read" : "manage";
  if (!(await findMailbox(db, userId, mailboxId, right))) return false;
  return db.transaction(async (tx) => {
    const [gone] = await tx
      .delete(teamMember)
      .where(
        and(
          eq(teamMember.mailboxId, mailboxId),
          eq(teamMember.userId, mateId),
          sql`${teamMember.role} <> 'own'`,
        ),
      )
      .returning({ id: teamMember.userId });
    if (gone) await letGo(tx as unknown as Db, mailboxId, mateId);
    return Boolean(gone);
  });
}

/** What someone had in a mailbox goes back: their conversations, and mail that has not left. */
async function letGo(db: Db, mailboxId: string, userId: string) {
  const here = sql`(select t.id from thread t where t.mailbox_id = ${mailboxId})`;
  await db
    .update(teamCase)
    .set({ assignedTo: null, assignedAt: null, lookedAt: null, updatedAt: new Date() })
    .where(and(eq(teamCase.assignedTo, userId), sql`${teamCase.threadId} in ${here}`));
  await db
    .delete(teamPresence)
    .where(and(eq(teamPresence.userId, userId), sql`${teamPresence.threadId} in ${here}`));
  const held = await db
    .update(outgoing)
    .set({ status: "draft", sendAt: null })
    .where(
      and(
        eq(outgoing.mailboxId, mailboxId),
        eq(outgoing.userId, userId),
        inArray(outgoing.status, ["held", "queued"]),
      ),
    )
    .returning({ id: outgoing.id });
  if (held.length)
    await db.delete(teamApproval).where(
      inArray(
        teamApproval.outgoingId,
        held.map((o) => o.id),
      ),
    );
}

/** The shared mailboxes someone works in, with the people in each. For names and choices. */
export async function teams(db: Db, userId: string) {
  const boxes = (await boxesFor(db, userId)).filter((box) => box.share);
  const people = await peopleIn(
    db,
    boxes.map((box) => box.id),
  );
  return boxes.map((box) => ({
    box,
    right: box.right,
    share: box.share as NonNullable<typeof box.share>,
    people: people.filter((p) => p.mailboxId === box.id),
  }));
}
