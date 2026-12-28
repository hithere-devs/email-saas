import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  file,
  type mailbox,
  type outgoing,
  type Person,
  teamApproval,
  teamCase,
  teamPresence,
  thread,
} from "../../db/schema";
import { boxesFor, findMailbox } from "../../mail/access";
import { tellApprovers } from "./approve";
import { nameIn, openShare, record } from "./history";

type Row = typeof outgoing.$inferSelect;
type Box = typeof mailbox.$inferSelect;

/** Whether someone else has to say yes before mail of this person leaves this mailbox. */
export async function needsApproval(db: Db, userId: string, mailboxId: string) {
  const box = await findMailbox(db, userId, mailboxId, "answer");
  return Boolean(box?.share?.approval && box.right === "answer");
}

/** Puts mail before the others. It cannot leave until one of them says yes. */
export async function askApproval(db: Db, row: Row, sendAt: Date | undefined) {
  const asked = { state: "waiting" as const, sendAt: sendAt ?? null, decidedBy: null, note: "" };
  await db
    .insert(teamApproval)
    .values({ outgoingId: row.id, ...asked })
    .onConflictDoUpdate({
      target: teamApproval.outgoingId,
      set: { ...asked, askedAt: new Date() },
    });
  if (!row.userId) return;
  const { id, mailboxId, subject, userId: writer } = row;
  await tellApprovers(db, { id, mailboxId, subject, writer });
  if (!row.threadId) return;
  const name = await nameIn(db, row.mailboxId, row.userId);
  await record(db, { threadId: row.threadId, userId: row.userId, name, deed: "asked" });
}

export type Leaving =
  { go: true; from: Person } | { go: false; hold: true } | { go: false; hold: false; why: string };

/**
 * The last look before mail leaves a mailbox, whatever put it on its way. The writer may have lost
 * the right since, or still needs a yes. Also decides which name is on it.
 */
export async function beforeLeaving(db: Db, row: Row, box: Box): Promise<Leaving> {
  const writer = row.userId ?? box.userId;
  const share = await openShare(db, box.id);
  if (writer !== box.userId) {
    const mine = await findMailbox(db, writer, box.id, "answer");
    if (!mine) return { go: false, hold: false, why: "You can no longer send from this mailbox." };
    if (mine.share?.approval && mine.right === "answer") {
      const [found] = await db
        .select({ state: teamApproval.state })
        .from(teamApproval)
        .where(eq(teamApproval.outgoingId, row.id));
      if (found?.state !== "approved") return { go: false, hold: true };
    }
  }
  if (!share || share.settings.names === "mailbox")
    return { go: true, from: { name: box.name, address: box.address } };
  const person =
    (await boxesFor(db, writer, "answer")).find((b) => b.id === box.id)?.name ?? box.name;
  const name = share.settings.names === "both" ? `${person} (${box.label || box.name})` : person;
  return { go: true, from: { name, address: box.address } };
}

/** After an answer from a shared mailbox: who sent it, whose it is now, and where it goes. */
export async function afterLeaving(
  db: Db,
  { row, box, threadId, messageId }: { row: Row; box: Box; threadId: string; messageId: string },
) {
  const share = await openShare(db, box.id);
  if (!share) return;
  const writer = row.userId ?? box.userId;
  const name = await nameIn(db, box.id, writer);
  await record(db, { threadId, userId: writer, name, deed: "answered", messageId });
  await db
    .delete(teamPresence)
    .where(and(eq(teamPresence.threadId, threadId), eq(teamPresence.userId, writer)));
  if (share.settings.takeOnAnswer) {
    const [taken] = await db
      .insert(teamCase)
      .values({ threadId, assignedTo: writer, assignedAt: new Date() })
      .onConflictDoUpdate({
        target: teamCase.threadId,
        set: { assignedTo: writer, assignedAt: new Date(), updatedAt: new Date() },
        setWhere: sql`${teamCase.assignedTo} is null`,
      })
      .returning({ threadId: teamCase.threadId });
    if (taken) await record(db, { threadId, userId: writer, name, deed: "taken" });
  }
  const { afterAnswer } = share.settings;
  if (afterAnswer !== "sort")
    await db
      .update(thread)
      .set({
        sortedBy: "person",
        ...(afterAnswer === "waiting"
          ? { status: "inbox" as const, lane: "waiting" as const }
          : { status: "done" as const }),
      })
      .where(eq(thread.id, threadId));
}

/** Files of others that are already in mail someone may approve, so they can look at them first. */
export async function readHeldFile(db: Db, userId: string, fileId: string) {
  const boxes = (await boxesFor(db, userId, "answer")).filter(
    (box) => box.share?.approval && (box.right !== "answer" || box.share.approvers === "anyone"),
  );
  if (!boxes.length) return null;
  const [found] = await db
    .select()
    .from(file)
    .where(
      and(
        eq(file.id, fileId),
        ne(file.userId, userId),
        sql`exists (
          select 1 from outgoing o where ${fileId} = any(o.file_ids) and o.status = 'held'
            and ${inArray(
              sql`o.mailbox_id`,
              boxes.map((box) => box.id),
            )}
        )`,
      ),
    );
  return found ?? null;
}
