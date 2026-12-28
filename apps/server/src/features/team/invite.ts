import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  feature,
  mailbox,
  type Role,
  teamInvite,
  teamMember,
  teamShare,
  user,
} from "../../db/schema";
import { boxesFor } from "../../mail/access";
import { fillIn } from "../settings";
import { type ShareSettings, shareSettings } from "./share";

const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const DAY = 86_400_000;
/** How long an account may take to be made with an invitation, before someone else can try. */
const CLAIM_MINUTES = 10;

/** Said to the person, who can do something about it. */
export class InviteProblem extends Error {}
const GONE = "This invitation no longer works. Ask for a new one.";

/** Makes a link that works once. The key is in the answer and is not kept, so it shows only now. */
export async function invite(
  db: Db,
  userId: string,
  input: { mailboxIds: string[]; role: Role; address?: string | null; days: number },
  now = new Date(),
) {
  const managed = await boxesFor(db, userId, "manage");
  const ids = [...new Set(input.mailboxIds)];
  if (!ids.length || !ids.every((id) => managed.some((box) => box.id === id && box.share)))
    throw new InviteProblem("You can only invite people to shared mailboxes that you manage.");
  const key = randomBytes(24).toString("base64url");
  const [saved] = await db
    .insert(teamInvite)
    .values({
      keyHash: hash(key),
      userId,
      mailboxIds: ids,
      role: input.role,
      address: input.address?.trim().toLowerCase() || null,
      expiresAt: new Date(now.getTime() + input.days * DAY),
    })
    .returning({ id: teamInvite.id, expiresAt: teamInvite.expiresAt });
  if (!saved) throw new Error("The invitation was not saved.");
  return { ...saved, key };
}

/** Invitations that still work, for mailboxes this person manages. */
export async function listInvites(db: Db, userId: string, now = new Date()) {
  const managed = (await boxesFor(db, userId, "manage")).map((box) => box.id);
  if (!managed.length) return [];
  const rows = await db
    .select({ invite: teamInvite, by: user.name })
    .from(teamInvite)
    .innerJoin(user, eq(user.id, teamInvite.userId))
    .where(and(isNull(teamInvite.usedAt), gt(teamInvite.expiresAt, now)))
    .orderBy(desc(teamInvite.createdAt));
  return rows
    .filter(({ invite }) => invite.mailboxIds.some((id) => managed.includes(id)))
    .map(({ invite: { id, mailboxIds, role, address, expiresAt }, by }) => ({
      id,
      mailboxIds: mailboxIds.filter((box) => managed.includes(box)),
      role,
      address,
      expiresAt,
      by,
    }));
}

export async function revokeInvite(db: Db, userId: string, id: string) {
  if (!(await listInvites(db, userId)).some((i) => i.id === id)) return false;
  await db.delete(teamInvite).where(eq(teamInvite.id, id));
  return true;
}

/**
 * The invitation behind a key, when it still works. Whoever made it must still manage the
 * mailboxes, so nobody is let in by someone who has left.
 */
async function find(db: Db, key: string, now: Date) {
  const [found] = await db
    .select({ invite: teamInvite, by: user })
    .from(teamInvite)
    .innerJoin(user, eq(user.id, teamInvite.userId))
    .where(
      and(
        eq(teamInvite.keyHash, hash(key)),
        isNull(teamInvite.usedAt),
        gt(teamInvite.expiresAt, now),
      ),
    );
  if (!found) return null;
  const managed = await boxesFor(db, found.invite.userId, "manage");
  const boxes = managed.filter((box) => box.share && found.invite.mailboxIds.includes(box.id));
  return boxes.length ? { ...found, boxes } : null;
}

/** What the invited person sees before they decide. */
export async function lookAtInvite(db: Db, key: string, now = new Date()) {
  const found = await find(db, key, now);
  if (!found) return null;
  const { invite: given, by, boxes } = found;
  return {
    by: by.name,
    role: given.role,
    address: given.address,
    expiresAt: given.expiresAt,
    mailboxes: boxes.map(({ label, address, color }) => ({ label, address, color })),
  };
}

/**
 * Holds an invitation for one new account while that account is being made. On a private server this
 * is what opens the door, so two people can never come in with one link.
 */
export async function claimInvite(db: Db, key: string, address: string, now = new Date()) {
  const found = await find(db, key, now);
  const wanted = address.toLowerCase();
  if (!found || (found.invite.address && found.invite.address !== wanted)) return false;
  const [claimed] = await db
    .update(teamInvite)
    .set({ claimedAt: now, claimedBy: wanted })
    .where(
      and(
        eq(teamInvite.id, found.invite.id),
        isNull(teamInvite.usedAt),
        or(
          isNull(teamInvite.claimedAt),
          eq(teamInvite.claimedBy, wanted),
          lt(teamInvite.claimedAt, new Date(now.getTime() - CLAIM_MINUTES * 60_000)),
        ),
      ),
    )
    .returning({ id: teamInvite.id });
  return Boolean(claimed);
}

/** Lets someone in. Joining also turns shared mailboxes on for them, or they would see nothing. */
export async function acceptInvite(
  db: Db,
  key: string,
  person: { id: string; email: string },
  now = new Date(),
) {
  const found = await find(db, key, now);
  if (!found) throw new InviteProblem(GONE);
  const { invite: given, boxes } = found;
  if (given.address && given.address !== person.email.toLowerCase())
    throw new InviteProblem(`This invitation is for ${given.address}. Sign in with that address.`);
  const others = boxes.filter((box) => box.userId !== person.id);
  if (!others.length) throw new InviteProblem("These mailboxes are already yours.");
  return db.transaction(async (tx) => {
    const [used] = await tx
      .update(teamInvite)
      .set({ usedAt: now, usedBy: person.id })
      .where(and(eq(teamInvite.id, given.id), isNull(teamInvite.usedAt)))
      .returning({ id: teamInvite.id });
    if (!used) throw new InviteProblem(GONE);
    for (const box of others)
      await tx
        .insert(teamMember)
        .values({ mailboxId: box.id, userId: person.id, role: given.role, joinedAt: now })
        .onConflictDoUpdate({
          target: [teamMember.mailboxId, teamMember.userId],
          set: { role: given.role },
        });
    await tx
      .insert(feature)
      .values({ userId: person.id, name: "team", on: true })
      .onConflictDoUpdate({ target: [feature.userId, feature.name], set: { on: true } });
    return { mailboxIds: others.map((box) => box.id) };
  });
}

/** Old invitations say nothing any more. */
export const forgetInvites = (db: Db, now = new Date()) =>
  db.delete(teamInvite).where(lt(teamInvite.expiresAt, new Date(now.getTime() - 30 * DAY)));

/** Starts sharing a mailbox. Nobody can see it yet: that takes an invitation. */
export async function startSharing(db: Db, userId: string, mailboxId: string) {
  const [own] = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(and(eq(mailbox.id, mailboxId), eq(mailbox.userId, userId)));
  if (!own) return false;
  await db.transaction(async (tx) => {
    await tx.insert(teamShare).values({ mailboxId }).onConflictDoNothing();
    await tx.insert(teamMember).values({ mailboxId, userId, role: "own" }).onConflictDoNothing();
  });
  return true;
}

/** Ends sharing for good. Everyone else is out, and invitations for only this mailbox are gone. */
export async function stopSharing(db: Db, userId: string, mailboxId: string) {
  const [own] = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(and(eq(mailbox.id, mailboxId), eq(mailbox.userId, userId)));
  if (!own) return false;
  await db.transaction(async (tx) => {
    await tx.delete(teamShare).where(eq(teamShare.mailboxId, mailboxId));
    await tx.delete(teamMember).where(eq(teamMember.mailboxId, mailboxId));
    // The rest of an invitation for several mailboxes still works.
    await tx
      .update(teamInvite)
      .set({ mailboxIds: sql`array_remove(${teamInvite.mailboxIds}, ${mailboxId})` })
      .where(sql`${mailboxId} = any(${teamInvite.mailboxIds})`);
    await tx.delete(teamInvite).where(sql`cardinality(${teamInvite.mailboxIds}) = 0`);
  });
  return true;
}

/** Changes what holds for everyone in a shared mailbox. What is left out stays. */
export async function updateShare(db: Db, mailboxId: string, change: Partial<ShareSettings>) {
  const given: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) continue;
    const read = shareSettings.shape[key as keyof ShareSettings]?.safeParse(value);
    if (!read?.success)
      throw new InviteProblem(read?.error.issues[0]?.message ?? `There is no setting ${key}.`);
    given[key] = read.data;
  }
  return db.transaction(async (tx) => {
    const mine = eq(teamShare.mailboxId, mailboxId);
    const [row] = await tx.select().from(teamShare).where(mine).for("update");
    if (!row) return false;
    const before = fillIn(shareSettings, row.settings);
    // Mail from before this was turned on stays with nobody, until someone asks for it.
    const starts =
      (given.hand && given.hand !== "off" && before.hand === "off") ||
      (given.remind === true && !before.remind) ||
      (Array.isArray(given.rules) && given.rules.length > 0 && !before.rules.length);
    await tx
      .update(teamShare)
      .set({
        settings: { ...row.settings, ...given },
        ...(starts && { handSince: new Date() }),
      })
      .where(mine);
    return true;
  });
}
