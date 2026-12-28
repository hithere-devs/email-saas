import { and, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db";
import {
  attachment,
  feature,
  file,
  mailbox,
  message,
  outgoing,
  preferences,
  teamMember,
  teamShare,
  thread,
  user,
} from "../db/schema";
import { fillIn } from "../features/settings";
import { type ShareSettings, shareSettings } from "../features/team/share";
import type { MailboxPatch } from "./preferences";

/**
 * What someone may do with a mailbox. This file is the only place that decides it, and every query
 * for mail goes through it, so an ID from someone else's mailbox behaves as if it does not exist.
 *
 *   read    see its mail, and keep their own marks of what they read
 *   answer  also write from it, file its mail and hand conversations out
 *   manage  also its settings, and who works in it
 *   own     also connect it, remove it, and see how it signs in. Always exactly one person.
 */
export type Right = "read" | "answer" | "manage" | "own";
const roles: Record<Right, string[]> = {
  read: ["read", "answer", "manage"],
  answer: ["answer", "manage"],
  manage: ["manage"],
  own: [],
};

/**
 * Mailboxes of others that someone was let into. Both sides have shared mailboxes turned on, so the
 * owner stops all of it at once by turning that off, and nothing has to be deleted.
 */
const letInto = (userId: string, right: Right) => sql`
  select tm.mailbox_id as id, tm.in_combined, tm.role, tm.joined_at, ts.settings
  from team_member tm
  inner join team_share ts on ts.mailbox_id = tm.mailbox_id
  inner join mailbox tb on tb.id = tm.mailbox_id and tb.user_id <> tm.user_id
  inner join feature theirs on theirs.user_id = tb.user_id and theirs.name = 'team' and theirs."on"
  inner join feature mine on mine.user_id = tm.user_id and mine.name = 'team' and mine."on"
  where tm.user_id = ${userId} and tm.role in (${sql.join(
    [...roles[right], ""].map((role) => sql`${role}`),
    sql`, `,
  )})`;

/** The IDs of every mailbox where someone has at least this right. */
export const boxIds = (userId: string, right: Right) => sql`(
  select own.id from mailbox own where own.user_id = ${userId}
  union all select shared.id from (${letInto(userId, right)}) shared
)`;

/** Limits rows to mailboxes where this person has at least this right. */
export const may = (userId: string, right: Right, column: PgColumn): SQL =>
  sql`${column} in ${boxIds(userId, right)}`;

/** Limits rows to someone's own mailboxes. Mail that others share with them is left out. */
export function ownedBy(db: Db, userId: string, column: PgColumn): SQL {
  return inArray(
    column,
    db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.userId, userId)),
  );
}

/** Mail this person is writing. Drafts stay private, also between people who share a mailbox. */
export const writtenBy = (db: Db, userId: string) =>
  and(
    may(userId, "answer", outgoing.mailboxId),
    or(
      eq(outgoing.userId, userId),
      and(isNull(outgoing.userId), ownedBy(db, userId, outgoing.mailboxId)),
    ),
  );

/**
 * The mail in view: one mailbox, or all of them together. Mailboxes the person left out of the
 * combined view stay out of it, unless that would leave nothing to show. This is for reading only.
 */
export function inView(_db: Db, userId: string, mailboxId: string | undefined, column: PgColumn) {
  const shown = mailboxId
    ? sql`v.id = ${mailboxId}`
    : sql`(v.in_combined or not exists (select 1 from visible other where other.in_combined))`;
  return sql`${column} in (
    with visible as (
      select own.id, own.in_combined from mailbox own where own.user_id = ${userId}
      union all select shared.id, shared.in_combined from (${letInto(userId, "read")}) shared
    )
    select v.id from visible v where ${shown}
  )`;
}

/* Read and starred. In a shared mailbox each person can have their own. */

/** Shared mailboxes where this person keeps their own marks. Who can only read always does. */
const ownMarks = (userId: string) => sql`(
  select shared.id from (${letInto(userId, "read")}) shared
  where shared.role = 'read' or coalesce(shared.settings ->> 'reads', 'person') = 'person'
)`;
export async function boxesWithOwnMarks(db: Db, userId: string) {
  const rows = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(sql`${mailbox.id} in ${ownMarks(userId)}`);
  return new Set(rows.map((row) => row.id));
}
// Names are written out because Drizzle drops table names from single-table selects.
export const unreadFor = (userId: string) => sql<boolean>`(case
  when "thread"."mailbox_id" in ${ownMarks(userId)} then "thread"."status" = 'inbox' and exists (
    select 1 from message um
    where um.thread_id = "thread"."id" and not um.outgoing and um.sent_at > coalesce(
      (select us.read_at from team_seen us where us.thread_id = "thread"."id" and us.user_id = ${userId}),
      (select ut.joined_at from team_member ut where ut.mailbox_id = "thread"."mailbox_id" and ut.user_id = ${userId})
    )
  )
  else "thread"."unread" end)`;
export const starredFor = (userId: string) => sql<boolean>`(case
  when "thread"."mailbox_id" in ${ownMarks(userId)} then coalesce(
    (select ss.starred from team_seen ss where ss.thread_id = "thread"."id" and ss.user_id = ${userId}),
    false
  )
  else "thread"."starred" end)`;

/* Mailboxes the way one person sees them. */

export type OpenBox = typeof mailbox.$inferSelect & {
  right: Right;
  /** Set while others work in it too, with what they agreed on. */
  share: ShareSettings | null;
  /** Whose it is, when it is not this person's own. */
  ownerName: string | null;
};

/**
 * Every mailbox someone may use, their own first. The name and signature are the ones this person
 * writes with there, and the combined view is their own choice.
 */
export async function boxesFor(db: Db, userId: string, right: Right = "read"): Promise<OpenBox[]> {
  const rows = await db
    .select({ box: mailbox, share: teamShare, member: teamMember, owner: user, on: feature.on })
    .from(mailbox)
    .innerJoin(user, eq(user.id, mailbox.userId))
    .leftJoin(teamShare, eq(teamShare.mailboxId, mailbox.id))
    .leftJoin(feature, and(eq(feature.userId, mailbox.userId), eq(feature.name, "team")))
    .leftJoin(teamMember, and(eq(teamMember.mailboxId, mailbox.id), eq(teamMember.userId, userId)))
    .where(may(userId, right, mailbox.id))
    .orderBy(sql`${mailbox.userId} <> ${userId}`, mailbox.createdAt);
  const [me] = rows.some((row) => row.box.userId !== userId)
    ? await db.select({ name: user.name }).from(user).where(eq(user.id, userId))
    : [];
  return rows.map(({ box, share, member, owner, on }) => {
    const mine = box.userId === userId;
    const agreed = share && on ? fillIn(shareSettings, share.settings) : null;
    return {
      ...box,
      right: mine ? "own" : (member?.role as Right),
      share: agreed,
      ownerName: mine ? null : owner.name || box.name,
      ...(agreed &&
        agreed.names !== "mailbox" && {
          name: member?.name || (mine ? box.name : me?.name) || box.name,
        }),
      ...(agreed?.signatures === "person" && { signature: member?.signature ?? "" }),
      ...(!mine && { inCombined: member?.inCombined ?? true }),
    };
  });
}

/** One mailbox by ID, or the one that mail leaves from first. Null when they lack the right. */
export async function findMailbox(
  db: Db,
  userId: string,
  mailboxId?: string,
  right: Right = "own",
): Promise<OpenBox | null> {
  const boxes = await boxesFor(db, userId, right);
  if (mailboxId) return boxes.find((box) => box.id === mailboxId) ?? null;
  const [chosen] = await db
    .select({ id: preferences.defaultMailboxId })
    .from(preferences)
    .where(eq(preferences.userId, userId));
  return boxes.find((box) => box.id === chosen?.id) ?? boxes[0] ?? null;
}

/** Changes how one mailbox looks and works. Returns false when it is not theirs to change. */
export async function updateMailbox(
  db: Db,
  userId: string,
  mailboxId: string,
  patch: MailboxPatch,
) {
  const box = await findMailbox(db, userId, mailboxId, "read");
  if (!box) return false;
  const { inCombined, signature, ...rest } = patch;
  // Some things are each person's own in a shared mailbox, and need no say over the mailbox.
  const own = {
    ...(box.right !== "own" && inCombined !== undefined && { inCombined }),
    ...(box.share?.signatures === "person" && signature !== undefined && { signature }),
  };
  const shared = {
    ...rest,
    ...(box.right === "own" && inCombined !== undefined && { inCombined }),
    ...(box.share?.signatures !== "person" && signature !== undefined && { signature }),
  };
  const hasShared = Object.keys(shared).length > 0;
  if (hasShared && box.right !== "own" && box.right !== "manage") return false;
  // An emptied style goes back to being learned from sent mail.
  const style =
    patch.style === undefined
      ? {}
      : { styleBy: patch.style.trim() ? ("person" as const) : null, styleAt: null };
  return db.transaction(async (tx) => {
    if (Object.keys(own).length)
      await tx
        .update(teamMember)
        .set(own)
        .where(and(eq(teamMember.mailboxId, mailboxId), eq(teamMember.userId, userId)));
    if (!hasShared) return true;
    const [saved] = await tx
      .update(mailbox)
      .set({ ...shared, ...style })
      .where(eq(mailbox.id, mailboxId))
      .returning({ id: mailbox.id });
    // Whatever was still on its way to the archive now stays in the inbox there.
    if (saved && patch.archiveOnDone === false)
      await tx.update(thread).set({ toArchive: false }).where(eq(thread.mailboxId, mailboxId));
    return Boolean(saved);
  });
}

export async function findAttachment(db: Db, userId: string, id: string) {
  const [found] = await db
    .select({
      name: attachment.name,
      mimeType: attachment.mimeType,
      partId: attachment.partId,
      fileId: attachment.fileId,
      /** Who added it, when it was sent from here. In a shared mailbox that can be someone else. */
      fileOwner: file.userId,
      contentId: attachment.contentId,
      externalId: message.externalId,
      box: mailbox,
    })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .leftJoin(file, eq(file.id, attachment.fileId))
    .where(and(eq(attachment.id, id), may(userId, "read", thread.mailboxId)));
  return found ?? null;
}
