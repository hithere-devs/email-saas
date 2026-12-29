import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { listConnectionTools, saveConnection } from "../agent/mcp";
import {
  answerCall,
  getTable,
  getTask,
  listTasks,
  removeTask,
  sayToTask,
  startTask,
  stopTask,
} from "../agent/tasks";
import { ToolProblem } from "../agent/tool";
import { MAX_ROWS, visible } from "../agent/tools/lists";
import { listTriggers, removeTrigger, saveTrigger, switchTrigger } from "../agent/triggers";
import { undoTask } from "../agent/undo";
import { canSearchWeb } from "../agent/web";
import { agentModel } from "../ai/model";
import { agentConnection, agentMemory, agentSkill, agentTool } from "../db/schema";
import { env } from "../env";
import { findMailbox } from "../mail/access";
import { bad, missing, userProcedure } from "./trpc";

const said = {
  text: z.string().trim().min(1).max(20_000),
  fileIds: z.array(z.string()).max(20).optional(),
};
const byId = z.object({ id: z.string() });
const things = {
  memory: agentMemory,
  skill: agentSkill,
  tool: agentTool,
  connection: agentConnection,
} as const;
/** Mistakes the person can do something about, in their words. */
const explain = (error: unknown): never => {
  if (error instanceof ToolProblem) throw bad(error.message);
  throw error;
};

export const agentRoutes = {
  /** The list of tasks, and what the agent can work with on this server. */
  agent: userProcedure.query(async ({ ctx }) => ({
    model: agentModel() ? (env().AGENT_MODEL ?? env().AI_MODEL ?? null) : null,
    webSearch: canSearchWeb(),
    tasks: await listTasks(ctx.db, ctx.user.id),
  })),

  /** One task with everything to show. Ask again every second while it is ready or working. */
  task: userProcedure.input(byId).query(async ({ ctx, input }) => {
    const found = await getTask(ctx.db, ctx.user.id, input.id);
    if (!found) throw missing("task");
    return found;
  }),

  startTask: userProcedure
    .input(
      z.object({
        ...said,
        mailboxId: z.string().optional(),
        startAt: z.date().optional(),
        repeat: z.enum(["day", "weekday", "week", "month"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!agentModel()) throw bad("No AI model is connected.");
      if (!(await findMailbox(ctx.db, ctx.user.id, input.mailboxId, "read")))
        throw missing("mailbox");
      return startTask(ctx.db, ctx.user.id, input);
    }),

  /** Says something in a task: a follow-up, a correction, or something new while it works. */
  sayToTask: userProcedure.input(byId.extend(said)).mutation(async ({ ctx, input }) => {
    if (!(await sayToTask(ctx.db, ctx.user.id, input.id, input))) throw missing("task");
    return { id: input.id };
  }),

  /**
   * Answers a call that waits: yes or no, or the answer to a question as the note. A key for a new
   * service goes from the person to the server, and never through the model.
   */
  answerCall: userProcedure
    .input(
      byId.extend({
        yes: z.boolean(),
        note: z.string().trim().max(4000).optional(),
        secret: z.string().trim().max(4000).optional(),
        /** For a whole plan: smaller numbers, or people who get nothing. Never more. */
        limits: z
          .object({
            send: z.number().int().min(0).optional(),
            trash: z.number().int().min(0).optional(),
            without: z.array(z.string()).max(1000).optional(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...answer } = input;
      if (!(await answerCall(ctx.db, ctx.user.id, id, answer).catch(explain)))
        throw missing("question");
      return { id };
    }),

  stopTask: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const stopped = await stopTask(ctx.db, ctx.user.id, input.id);
    if (!stopped) throw missing("task");
    return stopped;
  }),
  /** Takes back everything it did, as far as that is possible. The task itself stays. */
  undoTask: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const undone = await undoTask(ctx.db, ctx.user.id, input.id);
    if (!undone) throw missing("task");
    return undone;
  }),
  removeTask: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    await stopTask(ctx.db, ctx.user.id, input.id);
    if (!(await removeTask(ctx.db, ctx.user.id, input.id))) throw missing("task");
    return { id: input.id };
  }),

  /** Tasks that start by themselves when a certain email arrives. */
  triggers: userProcedure.query(({ ctx }) => listTriggers(ctx.db, ctx.user.id)),
  saveTrigger: userProcedure
    .input(
      z.object({
        id: z.string().optional(),
        task: z.string().trim().min(5).max(4000),
        fromAddress: z.string().trim().max(320).optional(),
        words: z.string().trim().max(200).optional(),
        condition: z.string().trim().max(300).optional(),
        mailboxId: z.string().nullish(),
      }),
    )
    .mutation(async ({ ctx, input: { id, ...values } }) => {
      const saved = await saveTrigger(ctx.db, ctx.user.id, values, id).catch(explain);
      if (!saved) throw missing(id ? "task" : "mailbox");
      return { id: saved.id };
    }),
  switchTrigger: userProcedure
    .input(byId.extend({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const saved = await switchTrigger(ctx.db, ctx.user.id, input.id, input.enabled);
      if (!saved) throw missing("task");
      return saved;
    }),
  removeTrigger: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const gone = await removeTrigger(ctx.db, ctx.user.id, input.id);
    if (!gone) throw missing("task");
    return gone;
  }),

  /** The rows of a list the agent made, for the person to look through. */
  taskList: userProcedure
    .input(
      byId.extend({
        name: z.string(),
        from: z.number().int().min(0).default(0),
        count: z.number().int().min(1).max(MAX_ROWS).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const found = await getTable(ctx.db, ctx.user.id, input.id, input.name);
      if (!found) throw missing("list");
      return {
        name: found.name,
        columns: found.columns,
        total: found.rows.length,
        rows: found.rows.slice(input.from, input.from + input.count).map(visible),
      };
    }),

  /** What the agent has learned: facts, skills, its own tools and connected services. */
  agentKnows: userProcedure.query(async ({ ctx }) => {
    const { db, user } = ctx;
    const [memories, skills, tools, connections] = await Promise.all([
      db
        .select({ id: agentMemory.id, text: agentMemory.text })
        .from(agentMemory)
        .where(eq(agentMemory.userId, user.id))
        .orderBy(asc(agentMemory.createdAt)),
      db.select().from(agentSkill).where(eq(agentSkill.userId, user.id)).orderBy(agentSkill.name),
      db.select().from(agentTool).where(eq(agentTool.userId, user.id)).orderBy(agentTool.name),
      db
        .select()
        .from(agentConnection)
        .where(eq(agentConnection.userId, user.id))
        .orderBy(agentConnection.name),
    ]);
    return {
      memories,
      skills: skills.map(({ userId: _, ...s }) => s),
      tools: tools.map(({ userId: _, ...t }) => t),
      // The key itself never leaves the server.
      connections: connections.map(({ userId: _, secret, ...c }) => ({
        ...c,
        hasKey: Boolean(secret),
      })),
    };
  }),
  addMemory: userProcedure
    .input(z.object({ text: z.string().trim().min(1).max(400) }))
    .mutation(async ({ ctx, input }) => {
      const [saved] = await ctx.db
        .insert(agentMemory)
        .values({ userId: ctx.user.id, text: input.text })
        .returning({ id: agentMemory.id });
      return saved;
    }),
  saveSkill: userProcedure
    .input(
      z.object({
        id: z.string().optional(),
        name: z.string().trim().min(1).max(60),
        description: z.string().trim().min(1).max(200),
        instructions: z.string().trim().min(1).max(8000),
      }),
    )
    .mutation(async ({ ctx, input: { id, ...values } }) => {
      const now = { ...values, updatedAt: new Date() };
      if (id) {
        const [saved] = await ctx.db
          .update(agentSkill)
          .set(now)
          .where(and(eq(agentSkill.id, id), eq(agentSkill.userId, ctx.user.id)))
          .returning({ id: agentSkill.id });
        if (!saved) throw missing("skill");
        return saved;
      }
      const [saved] = await ctx.db
        .insert(agentSkill)
        .values({ userId: ctx.user.id, ...now })
        .onConflictDoUpdate({ target: [agentSkill.userId, agentSkill.name], set: now })
        .returning({ id: agentSkill.id });
      return saved;
    }),
  /** Tries the service before it is saved, and says which tools it offers. */
  saveConnection: userProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(40),
        url: z.url().max(500),
        secret: z.string().trim().max(4000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => ({
      tools: await saveConnection(ctx.db, ctx.user.id, input).catch(explain),
    })),
  /** Asks a connected service which tools it has, to choose which may run without asking. */
  connectionTools: userProcedure.input(byId).query(async ({ ctx, input }) => {
    const tools = await listConnectionTools(ctx.db, ctx.user.id, input.id).catch(explain);
    if (!tools) throw missing("connection");
    return tools;
  }),
  updateConnection: userProcedure
    .input(
      byId.extend({
        enabled: z.boolean().optional(),
        trusted: z.array(z.string().max(200)).max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input: { id, ...patch } }) => {
      if (!Object.keys(patch).length) return { id };
      const [saved] = await ctx.db
        .update(agentConnection)
        .set(patch)
        .where(and(eq(agentConnection.id, id), eq(agentConnection.userId, ctx.user.id)))
        .returning({ id: agentConnection.id });
      if (!saved) throw missing("connection");
      return saved;
    }),
  updateTool: userProcedure
    .input(byId.extend({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const [saved] = await ctx.db
        .update(agentTool)
        .set({ enabled: input.enabled })
        .where(and(eq(agentTool.id, input.id), eq(agentTool.userId, ctx.user.id)))
        .returning({ id: agentTool.id });
      if (!saved) throw missing("tool");
      return saved;
    }),
  forget: userProcedure
    .input(byId.extend({ kind: z.enum(["memory", "skill", "tool", "connection"]) }))
    .mutation(async ({ ctx, input }) => {
      const table = things[input.kind];
      const [gone] = await ctx.db
        .delete(table)
        .where(and(eq(table.id, input.id), eq(table.userId, ctx.user.id)))
        .returning({ id: table.id });
      if (!gone) throw missing(input.kind);
      return gone;
    }),
};
