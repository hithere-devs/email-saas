import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../../db";
import {
  feature,
  type Lane,
  mailbox,
  type Person,
  type TeamDeed,
  type ThreadStatus,
  teamEvent,
  teamMember,
  teamShare,
  user,
} from "../../db/schema";
import { fillIn } from "../settings";
import { shareSettings } from "./share";

export const caseStates = ["open", "waiting", "closed"] as const;
export type CaseState = (typeof caseStates)[number];

/**
 * The state people see is the conversation's own: closed is Done, and waiting is the Waiting lane.
 * A second record of it would sooner or later say something else.
 */
export const stateOf = (t: { status: ThreadStatus; lane: Lane }): CaseState =>
  t.status !== "inbox" ? "closed" : t.lane === "waiting" ? "waiting" : "open";

/** Shared mailboxes with what was agreed there, while the owner has sharing on. */
export async function openShares(db: Db, mailboxIds: string[]) {
  if (!mailboxIds.length) return [];
  const rows = await db
    .select({ share: teamShare, box: mailbox })
    .from(teamShare)
    .innerJoin(mailbox, eq(mailbox.id, teamShare.mailboxId))
    .innerJoin(
      feature,
      and(eq(feature.userId, mailbox.userId), eq(feature.name, "team"), eq(feature.on, true)),
    )
    .where(inArray(teamShare.mailboxId, mailboxIds));
  return rows.map(({ share, box }) => ({
    ...share,
    box,
    settings: fillIn(shareSettings, share.settings),
  }));
}
export type Share = Awaited<ReturnType<typeof openShares>>[number];
export const openShare = async (db: Db, mailboxId: string) =>
  (await openShares(db, [mailboxId]))[0] ?? null;

/** The name others know someone by in one mailbox. */
export async function nameIn(db: Db, mailboxId: string, userId: string) {
  const [found] = await db
    .select({ own: teamMember.name, account: user.name })
    .from(user)
    .leftJoin(teamMember, and(eq(teamMember.userId, user.id), eq(teamMember.mailboxId, mailboxId)))
    .where(eq(user.id, userId));
  return found?.own || found?.account || "";
}

export async function record(
  db: Db,
  row: {
    threadId: string;
    userId: string | null;
    name: string;
    deed: TeamDeed;
    detail?: string;
    messageId?: string | null;
  },
) {
  await db.insert(teamEvent).values(row);
}

/** Writes down who moved conversations of a shared mailbox to another state. */
export async function recordStates(
  db: Db,
  userId: string,
  before: { id: string; mailboxId: string; status: ThreadStatus; lane: Lane }[],
  patch: { status?: ThreadStatus; lane?: Lane },
) {
  const shares = await openShares(db, [...new Set(before.map((t) => t.mailboxId))]);
  for (const t of before) {
    if (!shares.some((s) => s.mailboxId === t.mailboxId)) continue;
    const state = stateOf({ ...t, ...patch });
    if (state === stateOf(t)) continue;
    const name = await nameIn(db, t.mailboxId, userId);
    await record(db, { threadId: t.id, userId, name, deed: "state", detail: state });
  }
}

/** Says who sent an email of a conversation, when others work in the same mailbox. */
export async function writersOf(db: Db, userId: string, mailboxId: string, threadId: string) {
  if (!(await openShare(db, mailboxId))) return () => null;
  const rows = await db
    .select({ messageId: teamEvent.messageId, name: teamEvent.name, userId: teamEvent.userId })
    .from(teamEvent)
    .where(and(eq(teamEvent.threadId, threadId), eq(teamEvent.deed, "answered")));
  return (mail: { id: string; from: Person }) => {
    const known = rows.find((row) => row.messageId === mail.id);
    if (known) return known.userId === userId ? null : known.name;
    // From before it was shared, or straight from the mail service.
    return mail.from.name || mail.from.address;
  };
}
