import { and, asc, desc, eq, gt, inArray, not, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  mailbox,
  message,
  outgoing,
  teamCase,
  teamEvent,
  teamNote,
  teamPresence,
  thread,
  user,
} from "../../db/schema";
import { findMailbox, may, type Right } from "../../mail/access";
import { updateThreads } from "../../mail/threads";
import { tell } from "../phone/tell";
import { getFeature } from "../settings";
import { type CaseState, nameIn, record, stateOf } from "./history";
import { type Mate, mayAnswer, peopleIn } from "./people";

/** How long someone counts as being there after their browser last said so. */
export const PRESENT_SECONDS = 40;

/** A conversation of a shared mailbox, when this person has the right for it. */
async function open(db: Db, userId: string, threadId: string, right: Right) {
  const [found] = await db
    .select()
    .from(thread)
    .where(and(eq(thread.id, threadId), may(userId, right, thread.mailboxId)));
  const box = found && (await findMailbox(db, userId, found.mailboxId, right));
  return found && box?.share ? { thread: found, box, share: box.share } : null;
}

/** Everything about working together on one conversation. Null when its mailbox is not shared. */
export async function getConversation(db: Db, userId: string, threadId: string, now = new Date()) {
  const found = await open(db, userId, threadId, "read");
  if (!found) return null;
  const { box, share } = found;
  const people = await peopleIn(db, [box.id]);
  const since = new Date(now.getTime() - PRESENT_SECONDS * 1000);
  const [[given], notes, events, present, held] = await Promise.all([
    db.select().from(teamCase).where(eq(teamCase.threadId, threadId)),
    db
      .select({ note: teamNote, account: user.name })
      .from(teamNote)
      .leftJoin(user, eq(user.id, teamNote.userId))
      .where(eq(teamNote.threadId, threadId))
      .orderBy(asc(teamNote.createdAt)),
    db
      .select()
      .from(teamEvent)
      .where(eq(teamEvent.threadId, threadId))
      .orderBy(desc(teamEvent.id))
      .limit(100),
    db
      .select()
      .from(teamPresence)
      .where(
        and(
          eq(teamPresence.threadId, threadId),
          gt(teamPresence.at, since),
          not(eq(teamPresence.userId, userId)),
        ),
      ),
    db
      .select({ id: outgoing.id, userId: outgoing.userId })
      .from(outgoing)
      .where(and(eq(outgoing.threadId, threadId), eq(outgoing.status, "held"))),
  ]);
  const nameOf = (id: string | null) => people.find((p) => p.userId === id)?.name;
  return {
    mailboxId: box.id,
    right: box.right,
    state: stateOf(found.thread),
    assignedTo: given?.assignedTo ?? null,
    assignedAt: given?.assignedAt ?? null,
    people: people.map(shown(now)),
    mayNote: box.right !== "read" || share.readersNote,
    warn: share.warn,
    notes: notes.map(({ note, account }) => ({
      id: note.id,
      text: note.text,
      userId: note.userId,
      name: nameOf(note.userId) ?? account ?? "Someone who left",
      mentions: note.mentions,
      createdAt: note.createdAt,
      editedAt: note.editedAt,
      mine: note.userId === userId,
    })),
    events: events.reverse().map(({ threadId: _, ...event }) => event),
    present: present.flatMap(({ userId: id, doing }) => {
      const name = nameOf(id);
      return name ? [{ userId: id, name, doing }] : [];
    }),
    /** Answers that wait for a yes. */
    held: held.map(({ id, userId: by }) => ({ id, by: nameOf(by) ?? "", mine: by === userId })),
  };
}
const shown = (now: Date) => (p: Mate) => ({
  id: p.userId,
  name: p.name,
  role: p.role,
  away: Boolean(p.awayUntil && p.awayUntil > now),
});

/** Gives a conversation to someone, or to nobody. `by` is empty when the app does it by itself. */
export async function assign(
  db: Db,
  {
    threadId,
    mailboxId,
    to,
    by,
    subject,
    now = new Date(),
  }: {
    threadId: string;
    mailboxId: string;
    to: string | null;
    by: string | null;
    subject: string;
    now?: Date;
  },
) {
  const set = { assignedTo: to, assignedAt: to ? now : null, updatedAt: now };
  const [before] = await db
    .select({ to: teamCase.assignedTo })
    .from(teamCase)
    .where(eq(teamCase.threadId, threadId));
  if ((before?.to ?? null) === to) return false;
  await db
    .insert(teamCase)
    .values({ threadId, ...set, remindedAt: null, escalatedAt: null })
    // Whoever gets it hears about it again when it waits too long.
    .onConflictDoUpdate({
      target: teamCase.threadId,
      set: { ...set, remindedAt: null, escalatedAt: null },
    });
  const name = by ? await nameIn(db, mailboxId, by) : "";
  await record(db, {
    threadId,
    userId: by,
    name,
    deed: !to ? "released" : to === by ? "taken" : "given",
    detail: to && to !== by ? await nameIn(db, mailboxId, to) : "",
  });
  if (to && to !== by && (await getFeature(db, to, "team")).settings.tellGiven)
    await tell(db, to, {
      kind: "team",
      title: by ? `${name} gave you a conversation` : "A conversation for you",
      body: subject,
      url: `/mail/team/${threadId}`,
      tag: `team-${threadId}`,
    });
  return true;
}

export class TeamProblem extends Error {}

/** Someone gives conversations to a person, takes them, or lets go of them. */
export async function assignMany(db: Db, userId: string, threadIds: string[], to: string | null) {
  let changed = 0;
  for (const threadId of threadIds) {
    const found = await open(db, userId, threadId, "answer");
    if (!found) continue;
    if (to) {
      const mate = (await peopleIn(db, [found.box.id])).find((p) => p.userId === to);
      if (!mate) throw new TeamProblem("That person does not work in this mailbox.");
      if (!mayAnswer(mate))
        throw new TeamProblem(`${mate.name} can only read this mailbox, so they can't answer it.`);
    }
    const { subject } = found.thread;
    if (await assign(db, { threadId, mailboxId: found.box.id, to, by: userId, subject })) changed++;
  }
  return changed;
}

/** Open, waiting or closed. The conversation itself moves, so its lane and Done always agree. */
export async function setState(db: Db, userId: string, threadId: string, state: CaseState) {
  const found = await open(db, userId, threadId, "answer");
  if (!found) return false;
  if (stateOf(found.thread) === state) return true;
  await updateThreads(
    db,
    userId,
    [threadId],
    state === "closed"
      ? { status: "done" }
      : { status: "inbox", snoozedUntil: null, lane: state === "waiting" ? "waiting" : "reply" },
  );
  return true;
}

/* Notes */

/** Who a note names. The longest name that fits counts, so @Ana Maria is not taken for @Ana. */
export function mentionsIn(text: string, people: { userId: string; name: string }[]) {
  const found = new Set<string>();
  const lower = text.toLowerCase();
  const names = people
    .flatMap((p) => {
      const first = p.name.split(" ")[0] ?? p.name;
      const alone = people.filter((o) => o.name.split(" ")[0] === first).length === 1;
      return [p.name, ...(alone ? [first] : [])].map((name) => ({ name: name.toLowerCase(), p }));
    })
    .filter(({ name }) => name)
    .sort((a, b) => b.name.length - a.name.length);
  for (let at = lower.indexOf("@"); at >= 0; at = lower.indexOf("@", at + 1)) {
    const rest = lower.slice(at + 1);
    const hit = names.find(
      ({ name }) => rest.startsWith(name) && !/^[\p{L}\p{N}]/u.test(rest.slice(name.length)),
    );
    if (hit) found.add(hit.p.userId);
  }
  return [...found];
}

export async function writeNote(db: Db, userId: string, threadId: string, text: string) {
  const found = await open(db, userId, threadId, "read");
  if (!found || (found.box.right === "read" && !found.share.readersNote)) return null;
  const people = await peopleIn(db, [found.box.id]);
  const mentions = mentionsIn(text, people).filter((id) => id !== userId);
  const [saved] = await db
    .insert(teamNote)
    .values({ threadId, userId, text, mentions })
    .returning({ id: teamNote.id });
  if (!saved) throw new Error("The note was not saved.");
  await tellMentioned(db, userId, found, mentions, text);
  return { ...saved, mentions };
}
async function tellMentioned(
  db: Db,
  userId: string,
  { thread: t, box }: NonNullable<Awaited<ReturnType<typeof open>>>,
  to: string[],
  text: string,
) {
  if (!to.length) return;
  const name = await nameIn(db, box.id, userId);
  for (const id of to)
    if ((await getFeature(db, id, "team")).settings.tellMentions)
      await tell(db, id, {
        kind: "team",
        title: `${name} wrote you a note`,
        body: text.slice(0, 200),
        url: `/mail/team/${t.id}`,
        tag: `note-${t.id}`,
      });
}

/** Only the writer changes a note. Whoever looks after the mailbox can remove one. */
export async function changeNote(db: Db, userId: string, id: string, text: string | null) {
  const [note] = await db.select().from(teamNote).where(eq(teamNote.id, id));
  const found = note && (await open(db, userId, note.threadId, "read"));
  if (!note || !found) return false;
  const mine = note.userId === userId;
  if (text === null) {
    if (!mine && found.box.right !== "own" && found.box.right !== "manage") return false;
    await db.delete(teamNote).where(eq(teamNote.id, id));
    return true;
  }
  if (!mine) return false;
  const people = await peopleIn(db, [found.box.id]);
  const mentions = mentionsIn(text, people).filter((p) => p !== userId);
  await db
    .update(teamNote)
    .set({ text, mentions, editedAt: new Date() })
    .where(eq(teamNote.id, id));
  await tellMentioned(
    db,
    userId,
    found,
    mentions.filter((p) => !note.mentions.includes(p)),
    text,
  );
  return true;
}

/* Being there */

/** Says that someone has a conversation open. That also counts as having seen what names them. */
export async function present(
  db: Db,
  userId: string,
  threadId: string,
  doing: "reading" | "answering" | null,
  now = new Date(),
) {
  const found = await open(db, userId, threadId, "read");
  if (!found) return false;
  const { settings } = await getFeature(db, userId, "team");
  if (!doing || (doing === "reading" && !settings.showReading))
    await db
      .delete(teamPresence)
      .where(and(eq(teamPresence.threadId, threadId), eq(teamPresence.userId, userId)));
  else
    await db
      .insert(teamPresence)
      .values({ threadId, userId, doing, at: now })
      .onConflictDoUpdate({
        target: [teamPresence.threadId, teamPresence.userId],
        set: { doing, at: now },
      });
  await db
    .update(teamNote)
    .set({ seenBy: sql`array_append(${teamNote.seenBy}, ${userId})` })
    .where(
      and(
        eq(teamNote.threadId, threadId),
        sql`${userId} = any(${teamNote.mentions})`,
        sql`not ${userId} = any(${teamNote.seenBy})`,
      ),
    );
  return true;
}

export type Clash = { name: string; doing: "answering" | "answered" | "held"; at: Date };
/** Whether someone else is writing an answer, or has just sent one. Asked right before sending. */
export async function clash(
  db: Db,
  userId: string,
  threadId: string,
  now = new Date(),
): Promise<Clash | null> {
  const found = await open(db, userId, threadId, "answer");
  if (!found?.share.warn) return null;
  const { box, share } = found;
  const others = (column: typeof teamPresence.userId | typeof teamEvent.userId) =>
    sql`${column} is distinct from ${userId}`;
  const [answered] = await db
    .select({ name: teamEvent.name, at: teamEvent.createdAt })
    .from(teamEvent)
    .where(
      and(
        eq(teamEvent.threadId, threadId),
        eq(teamEvent.deed, "answered"),
        others(teamEvent.userId),
        gt(teamEvent.createdAt, new Date(now.getTime() - share.warnMinutes * 60_000)),
      ),
    )
    .orderBy(desc(teamEvent.id))
    .limit(1);
  if (answered) return { ...answered, doing: "answered" };
  const [leaving] = await db
    .select({
      userId: outgoing.userId,
      owner: mailbox.userId,
      status: outgoing.status,
      at: outgoing.updatedAt,
    })
    .from(outgoing)
    .innerJoin(mailbox, eq(mailbox.id, outgoing.mailboxId))
    .where(
      and(
        eq(outgoing.threadId, threadId),
        inArray(outgoing.status, ["held", "queued", "sending"]),
        sql`coalesce(${outgoing.userId}, ${mailbox.userId}) <> ${userId}`,
      ),
    )
    .limit(1);
  if (leaving)
    return {
      name: await nameIn(db, box.id, leaving.userId ?? leaving.owner),
      doing: leaving.status === "held" ? "held" : "answered",
      at: leaving.at,
    };
  const [writing] = await db
    .select({ userId: teamPresence.userId, at: teamPresence.at })
    .from(teamPresence)
    .where(
      and(
        eq(teamPresence.threadId, threadId),
        eq(teamPresence.doing, "answering"),
        others(teamPresence.userId),
        gt(teamPresence.at, new Date(now.getTime() - PRESENT_SECONDS * 1000)),
      ),
    )
    .limit(1);
  return writing
    ? { name: await nameIn(db, box.id, writing.userId), doing: "answering", at: writing.at }
    : null;
}

/** Who wrote each sent email of a conversation, for the names above them. */
export async function writersOf(db: Db, userId: string, threadId: string) {
  if (!(await open(db, userId, threadId, "read"))) return [];
  const rows = await db
    .select({ messageId: teamEvent.messageId, name: teamEvent.name, userId: teamEvent.userId })
    .from(teamEvent)
    .innerJoin(message, eq(message.id, teamEvent.messageId))
    .where(and(eq(teamEvent.threadId, threadId), eq(teamEvent.deed, "answered")));
  return rows.map(({ userId: by, ...row }) => ({ ...row, mine: by === userId }));
}
