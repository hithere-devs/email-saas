import { and, asc, desc, eq, gt, inArray, lt, lte, max, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  agentCall,
  agentEvent,
  agentTable,
  agentTask,
  type CallState,
  outgoing,
  type Repeat,
  type TaskStatus,
  thread,
} from "../db/schema";
import { may } from "../mail/access";
import { listFiles } from "../mail/files";
import { saveConnection } from "./mcp";
import type { Task } from "./tool";
import { type Agreed, cutDown } from "./tools/agree";
import { whatToUndo } from "./undo";

const CLAIM_MINUTES = 2;
const titleFrom = (text: string) => {
  const line = text.trim().split("\n", 1)[0] ?? "";
  return line.length > 70 ? `${line.slice(0, 67).trimEnd()}...` : line;
};

type NewTask = {
  text: string;
  fileIds?: string[];
  mailboxId?: string | null;
  startAt?: Date | null;
  repeat?: Repeat | null;
  /** What started it, when that was an email and not the person. */
  triggerId?: string | null;
};
export async function startTask(db: Db, userId: string, input: NewTask) {
  const { text, fileIds = [], mailboxId = null, startAt = null, repeat = null, triggerId } = input;
  const files = await listFiles(db, userId, fileIds);
  return db.transaction(async (tx) => {
    const [task] = await tx
      .insert(agentTask)
      .values({
        userId,
        mailboxId,
        title: titleFrom(text),
        startAt,
        repeat,
        triggerId,
        status: startAt ? "planned" : "ready",
      })
      .returning({ id: agentTask.id });
    if (!task) throw new Error("The task was not saved.");
    await tx
      .insert(agentEvent)
      .values({ taskId: task.id, kind: "person", text, fileIds: files.map((f) => f.id) });
    return task;
  });
}

const mine = (userId: string, id: string) =>
  and(eq(agentTask.id, id), eq(agentTask.userId, userId));

/** Adds a message. It reaches the agent before its next step, also while it is working. */
export async function sayToTask(
  db: Db,
  userId: string,
  id: string,
  { text, fileIds = [] }: { text: string; fileIds?: string[] },
) {
  const files = await listFiles(db, userId, fileIds);
  return db.transaction(async (tx) => {
    const [task] = await tx.select().from(agentTask).where(mine(userId, id)).for("update");
    if (!task) return false;
    await tx
      .insert(agentEvent)
      .values({ taskId: id, kind: "person", text, fileIds: files.map((f) => f.id) });
    // Whatever was waiting for a yes is off: the person said something else instead.
    await tx
      .update(agentCall)
      .set({
        state: sql`case when ${agentCall.tool} = 'ask_person' then 'done' else 'refused' end`,
        output: sql`case when ${agentCall.tool} = 'ask_person' then 'They answered in the next message.' else 'Not approved. The person wrote a message instead, which follows.' end`,
        finishedAt: new Date(),
      })
      .where(and(eq(agentCall.taskId, id), eq(agentCall.state, "waiting")));
    if (task.status !== "working")
      await tx
        .update(agentTask)
        .set({ status: "ready", error: null, updatedAt: new Date() })
        .where(eq(agentTask.id, id));
    return true;
  });
}

/** A yes, a no, or the answer to a question. */
export async function answerCall(
  db: Db,
  userId: string,
  callId: string,
  {
    yes,
    note: said = "",
    secret,
    limits,
  }: {
    yes: boolean;
    note?: string;
    secret?: string;
    /** For a whole plan: what the person made smaller before they said yes. */
    limits?: Parameters<typeof cutDown>[1];
  },
) {
  const connected = yes && secret ? await connectWithKey(db, userId, callId, secret) : null;
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select({ call: agentCall, task: agentTask })
      .from(agentCall)
      .innerJoin(agentTask, eq(agentTask.id, agentCall.taskId))
      .where(
        and(eq(agentCall.id, callId), eq(agentTask.userId, userId), eq(agentCall.state, "waiting")),
      )
      .for("update");
    if (!found) return false;
    const { call, task } = found;
    if (call.tool === "go_on") return goOn(tx as unknown as Db, task, call.id, yes, said);
    const answered = call.tool === "ask_person";
    const smaller = yes && limits && call.tool === "agree_plan";
    const state: CallState = answered || connected ? "done" : yes ? "ready" : "refused";
    const output = answered
      ? said || "They had no preference."
      : connected
        ? connected
        : yes
          ? null
          : `The person said no.${said ? ` They wrote: ${said}` : ""} Do not try the same again.`;
    await tx
      .update(agentCall)
      .set({
        state,
        output,
        ...(state !== "ready" && { finishedAt: new Date() }),
        ...(smaller && { preview: cutDown(call.preview as Agreed, limits) }),
      })
      .where(eq(agentCall.id, call.id));
    // Other questions may still be open. The task looks at that itself.
    if (task.status !== "working")
      await tx
        .update(agentTask)
        .set({ status: "ready", updatedAt: new Date() })
        .where(eq(agentTask.id, task.id));
    return true;
  });
}

/** Stops at the limit the person set, and asks whether it may go on. */
export async function askToGoOn(db: Db, task: Task) {
  const used = Math.round((task.tokens - task.tokensFrom) / 1000).toLocaleString("en");
  const [call] = await db
    .insert(agentCall)
    .values({
      taskId: task.id,
      toolCallId: `limit-${task.tokens}`,
      tool: "go_on",
      input: {},
      label: "This task has reached its limit. Go on?",
      state: "waiting",
      preview: { used: `${used},000` },
    })
    .onConflictDoNothing()
    .returning({ id: agentCall.id });
  if (call) await db.insert(agentEvent).values({ taskId: task.id, kind: "call", callId: call.id });
  await settle(db, task, "asking");
}
async function goOn(db: Db, task: Task, callId: string, yes: boolean, said: string) {
  await db
    .update(agentCall)
    .set({ state: yes ? "done" : "refused", output: said || null, finishedAt: new Date() })
    .where(eq(agentCall.id, callId));
  await db
    .update(agentTask)
    .set({
      status: yes ? "ready" : "stopped",
      tokensFrom: task.tokens,
      updatedAt: new Date(),
    })
    .where(eq(agentTask.id, task.id));
  return true;
}

/** The key goes straight from the person into the encrypted store. The model never sees it. */
async function connectWithKey(db: Db, userId: string, callId: string, secret: string) {
  const [found] = await db
    .select({ input: agentCall.input })
    .from(agentCall)
    .innerJoin(agentTask, eq(agentTask.id, agentCall.taskId))
    .where(
      and(
        eq(agentCall.id, callId),
        eq(agentTask.userId, userId),
        eq(agentCall.tool, "connect_service"),
        eq(agentCall.state, "waiting"),
      ),
    );
  if (!found) return null;
  const { name, url } = found.input as { name: string; url: string };
  const tools = await saveConnection(db, userId, { name, url, secret });
  return `Connected. It offers: ${tools.map((t) => t.name).join(", ")}. You can use them from the next step.`;
}

/** For when the server goes down: lets go of everything, so the next one carries on at once. */
export async function letGo(db: Db) {
  const ids = [...running.keys()];
  for (const controller of running.values()) controller.abort();
  if (ids.length)
    await db
      .update(agentTask)
      .set({ claimedAt: new Date(0), writing: "" })
      .where(and(inArray(agentTask.id, ids), eq(agentTask.status, "working")));
}

const running = new Map<string, AbortController>();
export const track = (id: string, controller: AbortController) => {
  running.set(id, controller);
  return () => void running.delete(id);
};

/** Stops at once. Mail it planned and that has not left goes back to drafts. */
export async function stopTask(db: Db, userId: string, id: string) {
  const [stopped] = await db
    .update(agentTask)
    .set({ status: "stopped", writing: "", claimedAt: null, updatedAt: new Date() })
    .where(and(mine(userId, id), notInArray(agentTask.status, ["done", "stopped", "failed"])))
    .returning({ id: agentTask.id });
  const [own] = stopped ? [stopped] : await db.select().from(agentTask).where(mine(userId, id));
  if (!own) return null;
  running.get(id)?.abort();
  // Whatever was still going to happen is off, also when they write something new later.
  await db
    .update(agentCall)
    .set({ state: "refused", output: "The person stopped it.", finishedAt: new Date() })
    .where(
      and(eq(agentCall.taskId, id), inArray(agentCall.state, ["waiting", "ready", "working"])),
    );
  const held = await holdMail(db, id);
  if (held) await note(db, id, `Stopped. ${held} emails that had not left are back in Drafts.`);
  return { held };
}
export async function holdMail(db: Db, taskId: string) {
  const held = await db
    .update(outgoing)
    .set({ status: "draft", sendAt: null })
    .where(and(eq(outgoing.taskId, taskId), eq(outgoing.status, "queued")))
    .returning({ id: outgoing.id });
  return held.length;
}

export const note = (db: Db, taskId: string, text: string) =>
  db.insert(agentEvent).values({ taskId, kind: "note", text });

export async function removeTask(db: Db, userId: string, id: string) {
  running.get(id)?.abort();
  const [gone] = await db.delete(agentTask).where(mine(userId, id)).returning({ id: agentTask.id });
  return Boolean(gone);
}

export const listTasks = (db: Db, userId: string) =>
  db
    .select({
      id: agentTask.id,
      title: agentTask.title,
      status: agentTask.status,
      startAt: agentTask.startAt,
      repeat: agentTask.repeat,
      updatedAt: agentTask.updatedAt,
    })
    .from(agentTask)
    .where(eq(agentTask.userId, userId))
    .orderBy(desc(agentTask.updatedAt))
    .limit(50);

/** Answers point at mail like [mail:1a2b3c4d]. This says which conversations those are. */
async function mailIn(db: Db, userId: string, texts: string[]) {
  const refs = [
    ...new Set(
      texts.flatMap((t) => [...t.matchAll(/\[mail:([\w-]{8})\]/g)].map((m) => m[1] ?? "")),
    ),
  ];
  if (!refs.length) return [];
  const rows = await db
    .select({ id: thread.id, subject: thread.subject, people: thread.people })
    .from(thread)
    .where(and(may(userId, "read", thread.mailboxId), inArray(sql`left(${thread.id}, 8)`, refs)));
  return rows.map((t) => ({
    ref: t.id.slice(0, 8),
    threadId: t.id,
    subject: t.subject,
    from: t.people[0]?.name || t.people[0]?.address || "",
  }));
}

/** Everything the page shows of one task. */
export async function getTask(db: Db, userId: string, id: string) {
  const [task] = await db.select().from(agentTask).where(mine(userId, id));
  if (!task) return null;
  const [events, calls, tables, mail] = await Promise.all([
    db.select().from(agentEvent).where(eq(agentEvent.taskId, id)).orderBy(asc(agentEvent.id)),
    db.select().from(agentCall).where(eq(agentCall.taskId, id)).orderBy(asc(agentCall.createdAt)),
    db
      .select({
        name: agentTable.name,
        columns: agentTable.columns,
        rows: sql<number>`jsonb_array_length(${agentTable.rows})`,
      })
      .from(agentTable)
      .where(eq(agentTable.taskId, id)),
    db
      .select({
        status: outgoing.status,
        count: sql<number>`count(*)::int`,
        next: max(outgoing.sendAt),
      })
      .from(outgoing)
      .where(eq(outgoing.taskId, id))
      .groupBy(outgoing.status),
  ]);
  const files = await listFiles(
    db,
    userId,
    events.flatMap((e) => e.fileIds),
  );
  const byId = new Map(calls.map((c) => [c.id, c]));
  const { messages: _, userId: __, claimedAt: ___, tokensFrom, tools, ...shown } = task;
  return {
    ...shown,
    events: events.map(({ taskId: _, fileIds, callId, ...e }) => {
      const call = callId ? byId.get(callId) : undefined;
      return {
        ...e,
        files: files.filter((f) => fileIds.includes(f.id)),
        call: call
          ? {
              id: call.id,
              tool: call.tool,
              label: call.label,
              state: call.state,
              preview: call.preview,
              progress: call.progress,
              // Long results stay on the server. The person sees what was done, and the answer.
              output: call.state === "failed" ? call.output : (call.output?.slice(0, 600) ?? null),
            }
          : null,
      };
    }),
    tables,
    mail,
    /** Read and written since the person last said something. The limit goes by this. */
    used: task.tokens - tokensFrom,
    undo: await whatToUndo(db, id),
    sources: await mailIn(
      db,
      userId,
      events.flatMap((e) => (e.kind === "agent" ? e.text : [])),
    ),
  };
}

export async function getTable(db: Db, userId: string, taskId: string, name: string) {
  const [found] = await db
    .select({ table: agentTable })
    .from(agentTable)
    .innerJoin(agentTask, eq(agentTask.id, agentTable.taskId))
    .where(and(mine(userId, taskId), eq(agentTable.name, name)));
  return found?.table ?? null;
}

const following = (from: Date, repeat: Repeat, now: Date) => {
  const next = new Date(from);
  do {
    if (repeat === "month") next.setUTCMonth(next.getUTCMonth() + 1);
    else next.setUTCDate(next.getUTCDate() + (repeat === "week" ? 7 : 1));
  } while (next <= now || (repeat === "weekday" && [0, 6].includes(next.getUTCDay())));
  return next;
};

/** Takes the next task that has something to do, also one whose server went away. */
export async function claimTask(db: Db, now = new Date()): Promise<Task | null> {
  const due = db
    .select({ id: agentTask.id })
    .from(agentTask)
    .where(
      or(
        eq(agentTask.status, "ready"),
        and(eq(agentTask.status, "planned"), lte(agentTask.startAt, now)),
        and(
          eq(agentTask.status, "working"),
          lt(agentTask.claimedAt, new Date(now.getTime() - CLAIM_MINUTES * 60_000)),
        ),
      ),
    )
    .orderBy(asc(agentTask.updatedAt))
    .limit(1)
    .for("update", { skipLocked: true });
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(agentTask).where(inArray(agentTask.id, due));
    if (!before) return null;
    const [task] = await tx
      .update(agentTask)
      .set({ status: "working", claimedAt: now, error: null, startAt: null, repeat: null })
      .where(eq(agentTask.id, before.id))
      .returning();
    // A task that repeats leaves the next one behind, so each time has its own history.
    if (before.status === "planned" && before.repeat && before.startAt) {
      const [first] = await tx
        .select()
        .from(agentEvent)
        .where(eq(agentEvent.taskId, before.id))
        .orderBy(asc(agentEvent.id))
        .limit(1);
      const [next] = await tx
        .insert(agentTask)
        .values({
          userId: before.userId,
          mailboxId: before.mailboxId,
          title: before.title,
          status: "planned",
          startAt: following(before.startAt, before.repeat, now),
          repeat: before.repeat,
        })
        .returning({ id: agentTask.id });
      if (next && first)
        await tx
          .insert(agentEvent)
          .values({ taskId: next.id, kind: "person", text: first.text, fileIds: first.fileIds });
    }
    return task ?? null;
  });
}

/** Keeps the claim, and says whether the person still wants it to go on. */
export async function stillWanted(db: Db, id: string) {
  const [task] = await db
    .update(agentTask)
    .set({ claimedAt: new Date() })
    .where(and(eq(agentTask.id, id), eq(agentTask.status, "working")))
    .returning({ id: agentTask.id });
  return Boolean(task);
}

/** Ends this turn of work, unless the person stopped it or said something in the meantime. */
export async function settle(
  db: Db,
  task: Pick<Task, "id">,
  status: Extract<TaskStatus, "asking" | "done" | "failed">,
  error: string | null = null,
) {
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: agentTask.status, seen: agentTask.seen })
      .from(agentTask)
      .where(eq(agentTask.id, task.id))
      .for("update");
    if (current?.status !== "working") return;
    const [unheard] = await tx
      .select({ id: agentEvent.id })
      .from(agentEvent)
      .where(
        and(
          eq(agentEvent.taskId, task.id),
          eq(agentEvent.kind, "person"),
          gt(agentEvent.id, current.seen),
        ),
      )
      .limit(1);
    // An answer that came while it was finishing its step.
    const [open] =
      status === "asking"
        ? await tx
            .select({ id: agentCall.id })
            .from(agentCall)
            .where(and(eq(agentCall.taskId, task.id), eq(agentCall.state, "waiting")))
            .limit(1)
        : [{ id: "" }];
    await tx
      .update(agentTask)
      .set({
        // After an error it waits for the person, or it would fail again and again.
        status: status !== "failed" && (unheard || !open) ? "ready" : status,
        error,
        writing: "",
        claimedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(agentTask.id, task.id));
  });
}
