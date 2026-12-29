import { type LanguageModel, type ModelMessage, streamText, type ToolSet } from "ai";
import { and, asc, desc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import { writerFor } from "../ai/autopilot";
import { lessonsFor } from "../ai/lessons";
import { agentAtOnce, agentModel, agentRoom, type Embedder, embedder } from "../ai/model";
import { forPerson } from "../ai/priority";
import { clip } from "../ai/prompt";
import type { Db } from "../db";
import { agentCall, agentEvent, agentMemory, agentSkill, agentTask } from "../db/schema";
import { featureTools } from "../features/tools";
import { boxesFor } from "../mail/access";
import { listFiles } from "../mail/files";
import { getPreferences } from "../mail/preferences";
import { offer } from "./groups";
import { makeRoom, openCalls, renameCalls, results, weigh, withoutMarks } from "./history";
import { connectedTools } from "./mcp";
import { markOutside } from "./outside";
import { instructions } from "./prompt";
import { askToGoOn, claimTask, settle, stillWanted, track } from "./tasks";
import { type Context, needsYes, short, type Task, type Toolbox, ToolProblem } from "./tool";
import { agreeTools } from "./tools/agree";
import { growTools, madeTools } from "./tools/grow";
import { listTools } from "./tools/lists";
import { mailTools } from "./tools/mail";
import { webTools } from "./tools/web";
import { writeTools } from "./tools/write";
import { openWeb, type Web } from "./web";

const MAX_STEPS = 200;
const HEARTBEAT = 20_000;
const builtIn: Toolbox = {
  ...growTools,
  ...agreeTools,
  ...mailTools,
  ...listTools,
  ...writeTools,
  ...webTools,
};

export type Deps = {
  model: LanguageModel;
  embed?: Embedder | null;
  web?: Web;
  atOnce?: number;
  /** How much the model can hold, in tokens. */
  room?: number;
  now?: () => Date;
};

/** Works on the next task, if there is one. Returns false when nothing waits. */
export async function workNext(db: Db, deps?: Deps): Promise<boolean> {
  const model = deps?.model ?? agentModel();
  if (!model) return false;
  const task = await claimTask(db, deps?.now?.());
  if (!task) return false;
  const controller = new AbortController();
  const untrack = track(task.id, controller);
  const heartbeat = setInterval(async () => {
    const wanted = await stillWanted(db, task.id).catch(() => true);
    if (!wanted) controller.abort();
  }, HEARTBEAT);
  try {
    await work(db, task, {
      model,
      embed: deps?.embed ?? embedder(),
      web: deps?.web ?? openWeb(),
      atOnce: deps?.atOnce ?? agentAtOnce(),
      room: deps?.room ?? agentRoom(),
      now: deps?.now ?? (() => new Date()),
      signal: controller.signal,
    });
  } catch (error) {
    if (!controller.signal.aborted) {
      console.error("The agent stopped:", error);
      await settle(db, task, "failed", inWords(error));
    }
  } finally {
    clearInterval(heartbeat);
    untrack();
  }
  return true;
}
const STOPPED = "The AI model stopped with an error.";
const inWords = (error: unknown) => {
  const text = error instanceof Error ? error.message : "";
  if (/401|403|api key|unauthori/i.test(text)) return "The AI service refused the key.";
  if (/429|rate limit|quota|balance/i.test(text))
    return "The AI service says the limit is reached, or the balance is used up.";
  if (/ECONNREFUSED|fetch failed|Cannot connect/i.test(text))
    return "The AI model could not be reached.";
  return STOPPED;
};

type Work = Required<Deps> & { signal: AbortSignal };

async function work(db: Db, claimed: Task, { room, now, ...rest }: Work) {
  let task = claimed;
  const { userId } = task;
  const { signal } = rest;
  const save = async (patch: Partial<typeof agentTask.$inferInsert>) => {
    const [saved] = await db
      .update(agentTask)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(agentTask.id, task.id))
      .returning();
    if (!saved) throw new Error("The task is gone.");
    task = saved;
  };

  let services = await connectedTools(db, userId);
  try {
    // A server that went away may have been in the middle of something.
    const cut = await db
      .select()
      .from(agentCall)
      .where(and(eq(agentCall.taskId, task.id), eq(agentCall.state, "working")));
    for (const call of cut)
      await db
        .update(agentCall)
        .set(
          builtIn[call.tool]?.repeatable
            ? { state: "ready" }
            : {
                state: "failed",
                output: "Cut off halfway. It may or may not have happened, so check first.",
                finishedAt: new Date(),
              },
        )
        .where(eq(agentCall.id, call.id));

    for (let step = 0; step < MAX_STEPS; step++) {
      signal.throwIfAborted();
      if (!(await stillWanted(db, task.id))) return;

      const [prefs, own, made, extra, memories, skills] = await Promise.all([
        getPreferences(db, userId),
        boxesFor(db, userId),
        madeTools(db, userId),
        featureTools(db, userId),
        db.select().from(agentMemory).where(eq(agentMemory.userId, userId)),
        db.select().from(agentSkill).where(eq(agentSkill.userId, userId)),
      ]);
      const said = await db
        .select({ text: agentEvent.text, files: agentEvent.fileIds })
        .from(agentEvent)
        .where(and(eq(agentEvent.taskId, task.id), eq(agentEvent.kind, "person")));
      const first = task.mailboxId ?? prefs.defaultMailboxId;
      // The one that new mail leaves from comes first, so one that can only be read comes last.
      const place = (box: (typeof own)[number]) =>
        box.id === first ? 0 : box.right === "read" ? 2 : 1;
      const boxes = own.sort((a, b) => place(a) - place(b));
      if (!boxes[0]) throw new ToolProblem("There is no mailbox.");
      const context: Context = {
        db,
        userId,
        task,
        boxes,
        me: await writerFor(db, { ...boxes[0], userId }),
        prefs,
        now: now(),
        spend: async (tokens) => {
          if (tokens)
            await db
              .update(agentTask)
              .set({ tokens: sql`${agentTask.tokens} + ${Math.round(tokens)}` })
              .where(eq(agentTask.id, task.id));
        },
        ...rest,
      };
      const {
        offered,
        all: tools,
        groupOf,
      } = offer(
        {
          builtIn,
          features: extra,
          made,
          services: services.tools,
          hasSkills: skills.length > 0,
        },
        said.some((e) => e.files.length) ? [...task.tools, "lists"] : task.tools,
        said.map((e) => e.text).join("\n"),
      );

      // First everything the model asked for.
      const open = openCalls(task.messages);
      if (open.length) {
        const calls = await runCalls(context, tools, open);
        if (calls.some((c) => c.state === "waiting")) return await settle(db, task, "asking");
        const limit = Math.max(1500, Math.floor((room * 3.6 * 0.35) / open.length));
        // Text by others always comes in these marks. The mail tools look at who wrote it.
        const looked = new Set(["search_mail", "list_mail", "read_mail"]);
        if (
          calls.some(
            (c) =>
              /<page\b/.test(c.output ?? "") ||
              (!looked.has(c.tool) && /<email\b/.test(c.output ?? "")),
          )
        )
          await markOutside(context);
        // What it opened stays open, and so does a set it used without asking for it.
        const opened = calls.flatMap((c) =>
          c.tool === "get_tools"
            ? ((c.input as { sets?: string[] }).sets ?? [])
            : (groupOf(c.tool) ?? []),
        );
        await save({
          tools: [...new Set([...task.tools, ...opened])],
          messages: [
            ...task.messages,
            results(
              open.map((o) => ({
                ...o,
                text: clip(
                  calls.find((c) => c.toolCallId === o.toolCallId)?.output ?? "Failed.",
                  limit,
                ),
              })),
            ),
          ],
        });
        if (open.some((o) => o.toolName === "connect_service")) {
          await services.close();
          services = await connectedTools(db, userId);
        }
        continue;
      }

      const rules = instructions(context, {
        memories,
        skills,
        missing: services.failed,
        lessons: await lessonsFor(
          db,
          userId,
          boxes.map((box) => box.id),
        ),
      });

      // Then what the person said since.
      const heard = await db
        .select()
        .from(agentEvent)
        .where(
          and(
            eq(agentEvent.taskId, task.id),
            eq(agentEvent.kind, "person"),
            gt(agentEvent.id, task.seen),
          ),
        )
        .orderBy(asc(agentEvent.id));
      if (heard.length) {
        const files = await listFiles(
          db,
          userId,
          heard.flatMap((e) => e.fileIds),
        );
        const news = heard.map((e): ModelMessage => {
          const added = files.filter((f) => e.fileIds.includes(f.id));
          const list = added.map((f) => `${short(f.id)} "${f.name}"`).join(", ");
          return {
            role: "user",
            content: `${e.text}${list ? `\n\nFiles, read them with read_file: ${list}` : ""}`,
          };
        });
        await save({
          messages: [...task.messages, ...news],
          seen: heard.at(-1)?.id,
          // Someone is there and wants more, so the count for the limit starts again.
          tokensFrom: task.tokens,
        });
      } else if (task.messages.at(-1)?.role === "assistant") {
        // It had finished, and there is nothing new.
        return await settle(db, task, "done");
      }

      // Whatever it costs, it does not go on for ever without being asked to.
      if (prefs.agentTokens && task.tokens - task.tokensFrom >= prefs.agentTokens)
        return await askToGoOn(db, task);

      // The tools and rules take a good part of what a small model can hold.
      const taken = weigh([rules, Object.entries(offered).map(([n, t]) => [n, t.description])]);
      const messages = await forPerson(() =>
        makeRoom(context.model, task.messages, Math.max(4000, room - taken * 1.6 - 6500), signal),
      );
      const reply = await askTwice(context, offered, messages, rules);
      const { messages: answer, rename } = renameCalls(reply.messages, task.steps + 1);
      const calls: (typeof agentCall.$inferInsert)[] = [];
      for (const call of reply.calls)
        calls.push(
          await describe(
            context,
            tools,
            // Not on offer in this step, but it is there. It runs, and its set is open from now on.
            offered[call.toolName] ? call : { ...call, invalid: false, input: asData(call.input) },
            rename(call.toolCallId),
          ),
        );
      const nudged = isNudge(messages.at(-1));
      // After the note below a bare "Done" only means that the answer above it stands.
      const nothingNew = nudged && !reply.calls.length && /^\W*done\W*$/i.test(reply.text);
      await db.transaction(async (tx) => {
        if (reply.text.trim() && !nothingNew)
          await tx
            .insert(agentEvent)
            .values({ taskId: task.id, kind: "agent", text: reply.text.trim() });
        for (const call of calls) {
          const [saved] = await tx.insert(agentCall).values(call).returning({ id: agentCall.id });
          await tx.insert(agentEvent).values({ taskId: task.id, kind: "call", callId: saved?.id });
        }
        await tx
          .update(agentTask)
          .set({
            messages: [...messages, ...answer],
            writing: "",
            steps: sql`${agentTask.steps} + 1`,
            tokens: sql`${agentTask.tokens} + ${reply.tokens}`,
            updatedAt: new Date(),
          })
          .where(eq(agentTask.id, task.id));
      });
      await save({});
      if (reply.calls.length) continue;
      const empty = !reply.text.trim();
      if (nudged || !(empty || (await stoppedShort(db, task, reply.text))))
        return await settle(db, task, "done");
      const note = empty ? EMPTY : NUDGE;
      await save({ messages: [...task.messages, { role: "user", content: note }] });
    }
    await db.insert(agentEvent).values({
      taskId: task.id,
      kind: "note",
      text: "It has taken 200 steps, so it paused here. Write something to let it go on.",
    });
    await settle(db, task, "done");
  } finally {
    await services.close();
  }
}

const NUDGE =
  "(An automatic note, not from the person.) You stopped, but so far you only looked things up and said what you would do. Do now what the person asked for in their own messages, with your tools. Look up yourself what you still need. Never ask in words whether you may: tools that need a yes ask for it, and ask_person is there for a real question. If your last answer already is all they asked for, answer only: Done";
const EMPTY =
  "(An automatic note, not from the person.) Your last answer was empty. Go on with what the person asked for in their own messages, or give them your answer.";
const isNudge = (message: ModelMessage | undefined) =>
  message?.role === "user" && (message.content === NUDGE || message.content === EMPTY);
/** Tools that only look or prepare. */
const looking = new Set([
  "plan",
  "get_tools",
  "search_mail",
  "list_mail",
  "read_mail",
  "list_people",
  "read_file",
  "read_list",
  "open_skill",
]);
/** Words for something that is still to come. */
const announces =
  /\b(i will|i'll|i am going to|i'm going to|let me|next,? i|shall i|should i|may i|(do|would) you (want|like) me|do you have|could you (provide|give|tell|confirm))\b/i;
/**
 * It only talked about what it would do. Smaller models do that now and then. After reading text by
 * strangers it gets no such push: what it announces then may be their wish and not the person's.
 */
async function stoppedShort(db: Db, task: Task, said: string) {
  if (task.outside) return false;
  if (!task.plan.some((step) => step.state !== "done") && !announces.test(said)) return false;
  const [last] = await db
    .select({ at: agentEvent.createdAt, text: agentEvent.text })
    .from(agentEvent)
    .where(and(eq(agentEvent.taskId, task.id), eq(agentEvent.kind, "person")))
    .orderBy(desc(agentEvent.id))
    .limit(1);
  // A question is answered with words. A push would turn it into work nobody asked for.
  if (last?.text.trim().endsWith("?")) return false;
  const calls = await db
    .select({ tool: agentCall.tool, state: agentCall.state })
    .from(agentCall)
    .where(
      and(eq(agentCall.taskId, task.id), last ? gte(agentCall.createdAt, last.at) : undefined),
    );
  return calls.every((call) => looking.has(call.tool));
}

type Reply = {
  messages: ModelMessage[];
  text: string;
  tokens: number;
  calls: { toolCallId: string; toolName: string; input: unknown; invalid?: boolean }[];
};
/**
 * A model now and then writes something that its own server can't read. Nothing has happened by then,
 * so it is asked once more. A wrong key or an empty balance would only fail again.
 */
async function askTwice(...question: Parameters<typeof ask>): Promise<Reply> {
  try {
    return await ask(...question);
  } catch (error) {
    const [{ signal }] = question;
    if (signal.aborted || inWords(error) !== STOPPED) throw error;
    console.error("The model gave no usable answer, asking once more:", error);
    return ask(...question);
  }
}

/** One question to the model. What it writes is saved as it comes, for the page that watches. */
async function ask(
  c: Context,
  tools: Toolbox,
  messages: ModelMessage[],
  rules: string,
): Promise<Reply> {
  // Without a way to run them here: this file decides when a call runs, and after whose yes.
  const offered: ToolSet = Object.fromEntries(
    Object.entries(tools).map(([name, { description, input }]) => [
      name,
      { description, inputSchema: input },
    ]),
  ) as ToolSet;
  return forPerson(async () => {
    const result = streamText({
      model: c.model,
      ...(c.atOnce === 1 && { reasoning: "none" as const }),
      tools: offered,
      messages,
      instructions: rules,
      maxOutputTokens: 6000,
      abortSignal: c.signal,
      onError: () => {},
    });
    let text = "";
    let shown = 0;
    for await (const part of result.stream) {
      if (part.type === "error") throw part.error;
      if (part.type !== "text-delta") continue;
      text += part.text;
      if (Date.now() - shown < 400) continue;
      shown = Date.now();
      await c.db
        .update(agentTask)
        .set({ writing: withoutMarks(text) })
        .where(eq(agentTask.id, c.task.id));
    }
    const [calls, reply, usage] = await Promise.all([
      result.toolCalls,
      result.responseMessages,
      result.usage,
    ]);
    return {
      text: withoutMarks(text),
      // The SDK answers calls it does not know by itself. Here every call gets its result later.
      messages: (reply as ModelMessage[]).filter((m) => m.role !== "tool"),
      tokens: usage.totalTokens ?? 0,
      calls: calls as Reply["calls"],
    };
  });
}

const asData = (input: unknown) => {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input);
  } catch {
    return input;
  }
};

/** What to write down before anything happens, and whether the person has to agree first. */
async function describe(
  c: Context,
  tools: Toolbox,
  call: Reply["calls"][number],
  id: string,
): Promise<typeof agentCall.$inferInsert> {
  const tool = tools[call.toolName];
  const parsed = tool?.input.safeParse
    ? tool.input.safeParse(call.input)
    : { success: true as const, data: call.input };
  const failed = !tool
    ? `There is no tool called ${call.toolName}.`
    : call.invalid || !parsed.success
      ? `The input does not fit: ${clip(parsed.success ? "it was not valid JSON" : parsed.error.message, 600)}`
      : null;
  const values = {
    taskId: c.task.id,
    toolCallId: id,
    tool: call.toolName,
    input: call.input ?? {},
    label: call.toolName.replaceAll("_", " "),
  };
  let more: Partial<typeof agentCall.$inferInsert> = {};
  if (failed || !tool || !parsed.success)
    more = { state: "failed", output: failed, finishedAt: new Date() };
  else {
    const input = parsed.data;
    more = { input, label: clip(tool.label(input), 160) };
    try {
      const wrong = await tool.check?.(c, input);
      if (wrong) more = { ...more, state: "failed", output: wrong, finishedAt: new Date() };
      else if (await needsYes(tool, c.prefs.agentAsks, c, input))
        more = { ...more, state: "waiting", preview: (await tool.preview?.(c, input)) ?? input };
    } catch (error) {
      more = { ...more, state: "failed", output: tell(error), finishedAt: new Date() };
    }
  }
  return { ...values, ...more };
}
const tell = (error: unknown) => {
  if (error instanceof ToolProblem) return error.message;
  console.error("A tool of the agent failed:", error);
  return "The tool failed. Try another way.";
};

/** Runs what may run. Looking things up goes side by side, changes go one after the other. */
async function runCalls(c: Context, tools: Toolbox, open: { toolCallId: string }[]) {
  const mine = and(
    eq(agentCall.taskId, c.task.id),
    inArray(
      agentCall.toolCallId,
      open.map((o) => o.toolCallId),
    ),
  );
  const calls = await c.db.select().from(agentCall).where(mine).orderBy(asc(agentCall.createdAt));
  const ready = calls.filter((call) => call.state === "ready");
  const run = async (call: (typeof calls)[number]) => {
    // Only while it is still wanted: a call that was stopped stays stopped.
    const change = (patch: Partial<typeof agentCall.$inferInsert>) =>
      c.db
        .update(agentCall)
        .set(patch)
        .where(and(eq(agentCall.id, call.id), inArray(agentCall.state, ["ready", "working"])));
    await change({ state: "working" });
    try {
      const tool = tools[call.tool];
      if (!tool) throw new ToolProblem("This tool is no longer there.");
      const output = await tool.run(c, call.input, {
        id: call.id,
        progress: async (done, total) => void (await change({ progress: { done, total } })),
      });
      await change({ state: "done", output, finishedAt: new Date() });
    } catch (error) {
      // Stopped halfway. It stays marked as working, so a restart knows.
      if (c.signal.aborted) throw error;
      await change({ state: "failed", output: tell(error), finishedAt: new Date() });
    }
  };
  const looks = (call: (typeof calls)[number]) =>
    !tools[call.tool]?.asks && tools[call.tool]?.repeatable;
  await Promise.all(ready.filter(looks).map(run));
  for (const call of ready.filter((r) => !looks(r))) await run(call);
  return c.db.select().from(agentCall).where(mine);
}
