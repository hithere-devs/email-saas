import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db";
import {
  activity,
  agentCall,
  agentMade,
  agentMemory,
  agentSkill,
  agentTask,
  agentTrigger,
  type Made,
  outgoing,
  rule,
} from "../db/schema";
import { undoActivity } from "../mail/autopilot-rules";
import { discardDraft } from "../mail/outbox";
import { holdMail, note, stopTask } from "./tasks";

/** Notes something a task made, so it can be taken back with everything else. */
export const noteMade = (db: Db, taskId: string, kind: Made, ref: string) =>
  db.insert(agentMade).values({ taskId, kind, ref }).onConflictDoNothing();

/** What can be undone in the tables here. Everything else is somewhere outside. */
const covered = new Set([
  "file_mail",
  "trash_mail",
  "make_rule",
  "remember",
  "save_skill",
  "plan_task",
  "start_when",
  "send_drafts",
  "agree_plan",
  "go_on",
]);
const changes = new Set(["decide_sender", "leave_newsletters", "make_tool", "connect_service"]);

const mine = (userId: string, id: string) =>
  and(eq(agentTask.id, id), eq(agentTask.userId, userId));

/** In numbers: what undoing a task would take back, and what it can't. */
export async function whatToUndo(db: Db, taskId: string) {
  const [mail, made, mails, calls] = await Promise.all([
    db
      .select({ threadId: activity.threadId })
      .from(activity)
      .where(and(eq(activity.taskId, taskId), eq(activity.undone, false))),
    db.select().from(agentMade).where(eq(agentMade.taskId, taskId)),
    db.select({ status: outgoing.status }).from(outgoing).where(eq(outgoing.taskId, taskId)),
    db
      .select({ tool: agentCall.tool, label: agentCall.label, preview: agentCall.preview })
      .from(agentCall)
      .where(and(eq(agentCall.taskId, taskId), eq(agentCall.state, "done"))),
  ]);
  const count = (...statuses: string[]) => mails.filter((m) => statuses.includes(m.status)).length;
  return {
    conversations: new Set(mail.map((m) => m.threadId)).size,
    drafts: count("draft", "failed"),
    waiting: count("queued", "held"),
    made: made.filter((m) => m.kind !== "draft").length,
    /** Too late for these. */
    sent: count("sent", "sending"),
    stays: [
      ...new Set(
        calls
          .filter(
            (c) =>
              changes.has(c.tool) ||
              // It had to be agreed to, so it changed something, and nothing here knows how to undo it.
              (c.preview !== null && !covered.has(c.tool) && c.tool !== "ask_person"),
          )
          .map((c) => c.label),
      ),
    ].slice(0, 10),
  };
}

/** Takes back everything a task did, as far as that is possible, the last thing first. */
export async function undoTask(db: Db, userId: string, id: string) {
  const [task] = await db.select({ id: agentTask.id }).from(agentTask).where(mine(userId, id));
  if (!task) return null;
  await stopTask(db, userId, id);
  await holdMail(db, id);
  const before = await whatToUndo(db, id);
  const done = await db
    .select({ id: activity.id })
    .from(activity)
    .where(and(eq(activity.taskId, id), eq(activity.undone, false)))
    .orderBy(desc(activity.createdAt), desc(activity.id));
  for (const { id: activityId } of done) await undoActivity(db, userId, activityId);
  const drafts = await db
    .select({ id: outgoing.id })
    .from(outgoing)
    .where(and(eq(outgoing.taskId, id), inArray(outgoing.status, ["draft", "failed"])));
  for (const draft of drafts) await discardDraft(db, userId, draft.id);

  const made = await db.select().from(agentMade).where(eq(agentMade.taskId, id));
  const refs = (kind: Made) => made.flatMap((m) => (m.kind === kind ? m.ref : []));
  const gone = async (
    table: typeof rule | typeof agentMemory | typeof agentSkill | typeof agentTrigger,
    kind: Made,
  ) => {
    const ids = refs(kind);
    if (ids.length)
      await db.delete(table).where(and(inArray(table.id, ids), eq(table.userId, userId)));
  };
  await gone(rule, "rule");
  await gone(agentMemory, "memory");
  await gone(agentSkill, "skill");
  await gone(agentTrigger, "trigger");
  const planned = refs("task");
  if (planned.length)
    await db
      .delete(agentTask)
      .where(
        and(
          inArray(agentTask.id, planned),
          eq(agentTask.userId, userId),
          eq(agentTask.status, "planned"),
        ),
      );
  await db.delete(agentMade).where(eq(agentMade.taskId, id));
  await db.update(agentTask).set({ grant: null }).where(eq(agentTask.id, id));
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const parts = [
    before.conversations && `${count(before.conversations, "conversation")} back where they were`,
    drafts.length && `${count(drafts.length, "draft")} thrown away`,
    before.made && `${count(before.made, "thing")} it had set up removed`,
  ].filter(Boolean);
  await note(
    db,
    id,
    `You undid this task. ${parts.length ? `${parts.join(", ")}.` : "There was nothing to take back."}${before.sent ? ` ${count(before.sent, "email")} had already left.` : ""}`,
  );
  return before;
}
