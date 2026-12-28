import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../../db";
import { outgoing, teamApproval } from "../../db/schema";
import { boxesFor, type OpenBox } from "../../mail/access";
import { listFiles } from "../../mail/files";
import { getPreferences } from "../../mail/preferences";
import { tell } from "../phone/tell";
import { getFeature } from "../settings";
import { nameIn, record } from "./history";
import { mayAnswer, peopleIn } from "./people";

/** Whether this person may say yes to mail of others here. Never to their own. */
const mayApprove = (box: OpenBox) =>
  Boolean(box.share) &&
  (box.right === "own" ||
    box.right === "manage" ||
    (box.right === "answer" && box.share?.approvers === "anyone"));

/** Mail that waits for a yes, the longest waiting first. */
export async function listApprovals(db: Db, userId: string) {
  const boxes = (await boxesFor(db, userId, "answer")).filter(mayApprove);
  if (!boxes.length) return [];
  const rows = await db
    .select({ mail: outgoing, asked: teamApproval })
    .from(outgoing)
    .innerJoin(teamApproval, eq(teamApproval.outgoingId, outgoing.id))
    .where(and(eq(outgoing.status, "held"), eq(teamApproval.state, "waiting")))
    .orderBy(asc(teamApproval.askedAt));
  const mine = rows.filter(
    ({ mail }) => mail.userId !== userId && boxes.some((box) => box.id === mail.mailboxId),
  );
  return Promise.all(
    mine.map(async ({ mail, asked }) => ({
      id: mail.id,
      mailboxId: mail.mailboxId,
      threadId: mail.threadId,
      to: mail.to,
      cc: mail.cc,
      bcc: mail.bcc,
      subject: mail.subject,
      html: mail.html,
      by: mail.userId ? await nameIn(db, mail.mailboxId, mail.userId) : "",
      askedAt: asked.askedAt,
      sendAt: asked.sendAt,
      files: mail.userId ? await listFiles(db, mail.userId, mail.fileIds) : [],
    })),
  );
}

/** Says yes, and it leaves, or sends it back to the writer with a few words. */
export async function decide(
  db: Db,
  userId: string,
  id: string,
  { yes, note = "" }: { yes: boolean; note?: string },
  now = new Date(),
) {
  const waiting = (await listApprovals(db, userId)).find((mail) => mail.id === id);
  if (!waiting) return false;
  const { undoSeconds } = await getPreferences(db, userId);
  const soon = new Date(now.getTime() + undoSeconds * 1000);
  const sendAt = waiting.sendAt && waiting.sendAt > soon ? waiting.sendAt : soon;
  const mail = await db.transaction(async (tx) => {
    // Still waiting, so a yes never sends what the writer took back a moment ago.
    const [moved] = await tx
      .update(outgoing)
      .set(yes ? { status: "queued", sendAt } : { status: "draft", sendAt: null })
      .where(and(eq(outgoing.id, id), eq(outgoing.status, "held")))
      .returning();
    if (!moved) return null;
    await tx
      .update(teamApproval)
      .set({ state: yes ? "approved" : "refused", decidedBy: userId, note })
      .where(eq(teamApproval.outgoingId, id));
    return moved;
  });
  if (!mail) return false;
  const name = await nameIn(db, mail.mailboxId, userId);
  if (mail.threadId)
    await record(db, {
      threadId: mail.threadId,
      userId,
      name,
      deed: yes ? "approved" : "refused",
      detail: note,
    });
  if (!yes && mail.userId && (await getFeature(db, mail.userId, "team")).settings.tellApprovals)
    await tell(db, mail.userId, {
      kind: "team",
      title: `${name} sent your answer back`,
      body: note || mail.subject,
      url: "/mail/drafts",
      tag: `approval-${id}`,
    });
  return true;
}

/** Tells those who can say yes that something waits for them. */
export async function tellApprovers(
  db: Db,
  {
    mailboxId,
    writer,
    subject,
    id,
  }: { mailboxId: string; writer: string; subject: string; id: string },
) {
  const people = (await peopleIn(db, [mailboxId])).filter(
    (p) => mayAnswer(p) && p.userId !== writer,
  );
  const name = await nameIn(db, mailboxId, writer);
  for (const { userId } of people) {
    const box = (await boxesFor(db, userId, "answer")).find((b) => b.id === mailboxId);
    if (!box || !mayApprove(box)) continue;
    if (!(await getFeature(db, userId, "team")).settings.tellApprovals) continue;
    await tell(db, userId, {
      kind: "team",
      title: `${name} asks you to check an answer`,
      body: subject,
      url: "/mail/team",
      tag: `approval-${id}`,
    });
  }
}
