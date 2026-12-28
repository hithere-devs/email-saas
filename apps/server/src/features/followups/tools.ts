import { and, eq, like, or } from "drizzle-orm";
import { z } from "zod";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../../agent/tool";
import { openTable } from "../../agent/tools/lists";
import { findThreads } from "../../agent/tools/mail";
import { localTime } from "../../ai/clock";
import { quote } from "../../ai/prompt";
import { type FollowUpStep, followUp, outgoing } from "../../db/schema";
import { ownedBy } from "../../mail/access";
import { getFeature } from "../settings";
import { listRuns } from "./list";
import { listPlans, type Plan, planShape, savePlan } from "./plans";
import { CannotFollowUp, finishRun, notFinished, startRun } from "./runs";
import { chooseFor } from "./start";

const whenWords: Record<FollowUpStep["when"], string> = {
  unanswered: "if nobody answered",
  unopened: "if it was not opened",
  opened: "if it was opened but not answered",
  clicked: "if a link was clicked but it was not answered",
};
/** A plan the way a person would say it. */
export const describePlan = ({ steps }: Pick<Plan, "steps">) =>
  steps
    .map(
      (s, i) =>
        `${i ? "then" : "After"} ${s.days} day${s.days === 1 ? "" : "s"} ${whenWords[s.when]}: ${s.write === "ai" ? "a friendly reminder written from the conversation" : s.write === "guided" ? `written as told: ${s.text}` : `these words: ${s.text}`}${s.subject ? ` (new subject: ${s.subject})` : ""}`,
    )
    .join("\n");
const modeWords = {
  ask: "Each one waits for the person's yes.",
  draft: "Each one is put in Drafts.",
  send: "Each one is sent by itself.",
};

async function planNamed(c: Context, name?: string) {
  const plans = await listPlans(c.db, c.userId);
  const { settings } = await getFeature(c.db, c.userId, "followups");
  if (!name?.trim()) return plans.find((p) => p.id === settings.defaultPlanId) ?? plans[0];
  const wanted = name.trim().toLowerCase();
  const found =
    plans.find((p) => p.name.toLowerCase() === wanted) ??
    plans.find((p) => p.name.toLowerCase().includes(wanted));
  if (!found)
    throw new ToolProblem(
      `There is no plan ${name}. There are: ${plans.map((p) => p.name).join(", ")}. Make a new one with make_follow_up_plan.`,
    );
  return found;
}

const followInput = z.object({
  conversations: z
    .array(z.string())
    .max(500)
    .optional()
    .describe("Conversation IDs of mail that was already sent"),
  drafts: z
    .array(z.string())
    .max(500)
    .optional()
    .describe("Or draft IDs, also ones that are already on their way"),
  list: z.string().optional().describe("Or all drafts made from this list"),
  plan: z.string().optional().describe("Name of a plan. Leave out for the person's usual one"),
  how: z
    .enum(["ask", "draft", "send"])
    .optional()
    .describe("Only when the person said how. Leave out to keep to their settings"),
});

async function gather(c: Context, input: z.infer<typeof followInput>) {
  const plan = await planNamed(c, input.plan);
  if (!plan) throw new ToolProblem("There is no plan yet.");
  const { settings } = await getFeature(c.db, c.userId, "followups");
  const refs = (
    input.list
      ? (await openTable(c, input.list)).rows.flatMap((r) => (r.draft ? [r.draft] : []))
      : (input.drafts ?? [])
  )
    .map((r) => r.replace(/[^\w-]/g, ""))
    .filter((r) => r.length >= 8);
  const drafts = refs.length
    ? await c.db
        .select()
        .from(outgoing)
        .where(
          and(
            ownedBy(c.db, c.userId, outgoing.mailboxId),
            or(...refs.map((ref) => like(outgoing.id, `${ref.slice(0, 36)}%`))),
          ),
        )
    : [];
  const threads = input.conversations?.length ? await findThreads(c, input.conversations) : [];
  // Drafts that have left in the meantime are conversations now.
  const sent = drafts.flatMap((d) => (d.status === "sent" && d.threadId ? [d.threadId] : []));
  const open = drafts.filter((d) => ["draft", "queued", "failed"].includes(d.status));
  if (!open.length && !threads.length && !sent.length)
    throw new ToolProblem("There are no emails with those IDs.");
  return {
    plan,
    mode: input.how ?? settings.mode,
    open,
    threadIds: [...new Set([...threads.map((t) => t.id), ...sent])],
    names: [
      ...open.map((d) => d.to.map((p) => p.address).join(", ")),
      ...threads.map((t) => t.people.map((p) => p.address).join(", ") || t.subject),
    ],
  };
}

/** What the agent can do with it, while it is on. */
export const followupsTools: Toolbox = {
  follow_up: agentTool({
    description:
      "Follow up by itself when nobody answers, by one of the person's plans. For mail that was sent, for drafts, or for a whole list. It stops when they answer.",
    input: followInput,
    label: ({ conversations = [], drafts = [], list }) => {
      const n = conversations.length + drafts.length;
      return list
        ? `Follow up on the emails from ${list}`
        : `Follow up on ${n} email${n === 1 ? "" : "s"}`;
    },
    asks: "sending",
    repeatable: true,
    preview: async (c, input) => {
      const { plan, mode, names } = await gather(c, input);
      return {
        plan: plan.name,
        what_happens: describePlan(plan),
        each_time: modeWords[mode],
        emails: names.length,
        to:
          names.slice(0, 30).join(", ") +
          (names.length > 30 ? ` and ${names.length - 30} more` : ""),
      };
    },
    run: async (c, input) => {
      const { plan, mode, open, threadIds } = await gather(c, input);
      let started = 0;
      const problems: string[] = [];
      for (const draft of open)
        if (await chooseFor(c.db, c.userId, draft.id, { planId: plan.id, mode })) started++;
      for (const threadId of threadIds) {
        try {
          await startRun(c.db, c.userId, { threadId, plan, mode, now: c.now });
          started++;
        } catch (error) {
          if (!(error instanceof CannotFollowUp)) throw error;
          problems.push(`${short(threadId)}: ${error.message}`);
        }
      }
      return `"${plan.name}" follows up on ${started} email${started === 1 ? "" : "s"}. ${modeWords[mode]}${open.length ? " For drafts it starts once they are sent." : ""}${problems.length ? ` Not for ${problems.length}: ${problems.slice(0, 10).join("; ")}` : ""}`;
    },
  }),

  list_follow_ups: agentTool({
    description:
      "See the person's follow-up plans, which conversations are being followed up, what is due when, and which ended with an answer.",
    input: z.object({ show: z.enum(["plans", "going", "finished"]) }),
    label: ({ show }) =>
      show === "plans" ? "Looking at follow-up plans" : "Looking at follow-ups",
    repeatable: true,
    run: async (c, { show }) => {
      if (show === "plans") {
        const plans = await listPlans(c.db, c.userId);
        return plans.map((p) => `${p.name}\n${describePlan(p)}`).join("\n\n");
      }
      const all = await listRuns(c.db, c.userId, c.task.mailboxId ?? undefined, c.now);
      const rows = show === "finished" ? all.finished : [...all.waiting, ...all.coming];
      const lines = rows.slice(0, 100).map((r) => {
        const state =
          r.state === "finished"
            ? `${r.result} after ${r.sent} follow-up${r.sent === 1 ? "" : "s"}`
            : r.state === "asking"
              ? "waits for the person's yes"
              : r.state === "drafted"
                ? "is in Drafts"
                : `next on ${r.dueAt ? localTime(r.dueAt, c.me.timeZone) : "its way"}`;
        return `${short(r.id)} conversation ${short(r.threadId)}, "${quote(r.subject)}", ${r.planName}, step ${Math.min(r.step + 1, r.steps.length)} of ${r.steps.length}: ${state}`;
      });
      return `${lines.join("\n") || "None."}${rows.length > 100 ? `\nAnd ${rows.length - 100} more.` : ""}`;
    },
  }),

  stop_follow_ups: agentTool({
    description:
      "Stop following up, for conversations or follow-ups by ID, or for all of them. Mail that was sent stays sent.",
    input: z.object({ ids: z.array(z.string()).max(500).optional(), all: z.boolean().optional() }),
    label: ({ ids = [], all }) =>
      all ? "Stop every follow-up" : `Stop ${ids.length} follow-up${ids.length === 1 ? "" : "s"}`,
    asks: "change",
    run: async (c, { ids = [], all }) => {
      const refs = ids.map((r) => r.replace(/[^\w-]/g, "")).filter((r) => r.length >= 8);
      if (!all && !refs.length) throw new ToolProblem("Give the IDs, or all.");
      const runs = await c.db
        .select()
        .from(followUp)
        .where(
          and(
            eq(followUp.userId, c.userId),
            notFinished,
            all
              ? undefined
              : or(
                  ...refs.flatMap((r) => [
                    like(followUp.id, `${r}%`),
                    like(followUp.threadId, `${r}%`),
                  ]),
                ),
          ),
        );
      let stopped = 0;
      for (const run of runs) if (await finishRun(c.db, run, "stopped", { now: c.now })) stopped++;
      return `Stopped ${stopped}.`;
    },
  }),

  make_follow_up_plan: agentTool({
    description:
      "Save a new follow-up plan, or change one by giving its name. Fixed text may use {first name}, {name}, {subject}, {date}, {my first name}. Leave the subject empty to stay in the same conversation.",
    input: planShape,
    label: ({ name }) => `Save the follow-up plan "${name}"`,
    asks: "always",
    preview: async (_c, plan) => ({ name: plan.name, what_happens: describePlan(plan) }),
    run: async (c, plan) => {
      const plans = await listPlans(c.db, c.userId);
      const same = plans.find((p) => p.name.toLowerCase() === plan.name.toLowerCase());
      await savePlan(c.db, c.userId, { ...plan, id: same?.id });
      return `${same ? "Changed" : "Saved"} the plan "${plan.name}".${same ? " What is already going keeps the old steps." : ""}`;
    },
  }),
};
