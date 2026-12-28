import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { bad, missing, router, userProcedure } from "../../api/trpc";
import type { Db } from "../../db";
import { followUp, followUpMail } from "../../db/schema";
import { findMailbox } from "../../mail/access";
import { getFeature } from "../settings";
import { canStart, listRuns, planNumbers, runningOnes, runOf } from "./list";
import { choosePlan, deletePlan, listPlans, planShape, savePlan } from "./plans";
import {
  CannotFollowUp,
  findRun,
  finishRun,
  hoursFor,
  nextMoment,
  notFinished,
  skipStep,
  startRun,
} from "./runs";
import { chooseFor, expectedFor } from "./start";
import { approve } from "./work";

const mode = z.enum(["ask", "draft", "send"]);
const byId = z.object({ id: z.string() });
const view = z.object({ mailboxId: z.string().optional() });

async function mustFind(db: Db, userId: string, id: string) {
  const run = await findRun(db, userId, id);
  if (!run || run.state === "finished") throw missing("follow-up");
  return run;
}
const explain = (error: unknown): never => {
  if (error instanceof CannotFollowUp) throw bad(error.message);
  throw error;
};

export const followupsRoutes = router({
  plans: userProcedure.query(async ({ ctx }) => {
    const [plans, numbers] = await Promise.all([
      listPlans(ctx.db, ctx.user.id),
      planNumbers(ctx.db, ctx.user.id),
    ]);
    return plans.map(({ id, name, steps }) => ({
      id,
      name,
      steps,
      numbers: numbers.find((n) => n.planId === id) ?? null,
    }));
  }),
  savePlan: userProcedure
    .input(planShape.extend({ id: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const saved = await savePlan(ctx.db, ctx.user.id, input);
      if (!saved) throw missing("plan");
      return { id: saved.id };
    }),
  deletePlan: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const done = await deletePlan(ctx.db, ctx.user.id, input.id);
    if (done === "last") throw bad("Keep at least one plan. You can change this one instead.");
    if (done === "missing") throw missing("plan");
    return input;
  }),

  list: userProcedure
    .input(view.optional())
    .query(({ ctx, input }) => listRuns(ctx.db, ctx.user.id, input?.mailboxId)),
  running: userProcedure
    .input(view.optional())
    .query(({ ctx, input }) => runningOnes(ctx.db, ctx.user.id, input?.mailboxId)),
  forThread: userProcedure
    .input(z.object({ threadId: z.string() }))
    .query(async ({ ctx, input }) => ({
      run: await runOf(ctx.db, ctx.user.id, input.threadId),
      canStart: await canStart(ctx.db, ctx.user.id, input.threadId),
    })),

  /** What will happen after an email that is still being written. */
  expected: userProcedure
    .input(
      z.object({
        mailboxId: z.string(),
        id: z.string().optional(),
        threadId: z.string().nullable(),
        to: z.array(z.string().max(320)).max(100),
        html: z.string().max(500_000),
      }),
    )
    .query(async ({ ctx, input }) => {
      const box = await findMailbox(ctx.db, ctx.user.id, input.mailboxId);
      if (!box) throw missing("mailbox");
      const to = input.to.map((address) => ({ name: "", address }));
      const found = await expectedFor(ctx.db, box, { ...input, to, cc: [] });
      if (!found) return null;
      const { settings } = await getFeature(ctx.db, ctx.user.id, "followups");
      const first = found.plan?.steps[0];
      const hours = await hoursFor(ctx.db, ctx.user.id, settings);
      return {
        planId: found.plan?.id ?? null,
        mode: found.mode,
        chosen: found.chosen,
        firstAt: first ? nextMoment(new Date(Date.now() + first.days * 86_400_000), hours) : null,
      };
    }),
  /** Remembered with the draft, until it leaves. */
  choose: userProcedure
    .input(
      z.object({ outgoingId: z.string(), planId: z.string().nullable(), mode: mode.nullish() }),
    )
    .mutation(async ({ ctx, input: { outgoingId, ...choice } }) => {
      if (!(await chooseFor(ctx.db, ctx.user.id, outgoingId, choice))) throw missing("draft");
      return { outgoingId };
    }),

  start: userProcedure
    .input(z.object({ threadId: z.string(), planId: z.string(), mode: mode.nullish() }))
    .mutation(async ({ ctx, input }) => {
      const plan = await choosePlan(ctx.db, ctx.user.id, null, input.planId);
      if (!plan) throw missing("plan");
      const run = await startRun(ctx.db, ctx.user.id, {
        threadId: input.threadId,
        plan,
        mode: input.mode,
      }).catch(explain);
      return { id: run?.id, dueAt: run?.dueAt ?? null };
    }),

  /** Another day, another way of deciding, or other words for what waits. */
  change: userProcedure
    .input(
      z.object({
        id: z.string(),
        dueAt: z
          .date()
          .refine(
            (at) => at.getTime() < Date.now() + 366 * 86_400_000,
            "Pick a time within a year.",
          )
          .optional(),
        mode: mode.optional(),
        text: z.string().trim().min(1).max(20_000).optional(),
        subject: z.string().trim().min(1).max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input: { id, dueAt, mode, text, subject } }) => {
      const run = await mustFind(ctx.db, ctx.user.id, id);
      if (dueAt || mode)
        await ctx.db
          .update(followUp)
          .set({
            ...(mode && { mode }),
            // One that waits for a yes goes back to waiting for its day. Its words are kept.
            ...(dueAt &&
              (run.state === "asking" || run.state === "running") && {
                dueAt,
                state: "running" as const,
                note: null,
              }),
          })
          .where(and(eq(followUp.id, run.id), notFinished));
      if (text || subject)
        await ctx.db
          .update(followUpMail)
          .set({ ...(text && { text }), ...(subject && { subject }), note: null })
          .where(
            and(
              eq(followUpMail.followUpId, run.id),
              eq(followUpMail.step, run.step),
              eq(followUpMail.state, "ready"),
            ),
          );
      return { id };
    }),
  send: userProcedure
    .input(
      z.object({
        id: z.string(),
        text: z.string().trim().min(1).max(20_000).optional(),
        subject: z.string().trim().min(1).max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input: { id, ...words } }) => {
      const run = await mustFind(ctx.db, ctx.user.id, id);
      const done = await approve(ctx.db, run, words);
      if (done.state === "finished") {
        const now = await findRun(ctx.db, ctx.user.id, id);
        throw bad(
          now?.result === "answered"
            ? "They have just answered, so this was not sent."
            : (now?.note ?? "This is no longer needed, so it was not sent."),
        );
      }
      if (done.state !== "sent") throw bad("This has changed in the meantime. Have another look.");
      return { id: done.id, to: done.to, sendAt: done.sendAt };
    }),
  skip: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const run = await mustFind(ctx.db, ctx.user.id, input.id);
    if (!(await skipStep(ctx.db, run, "You left this one out.")))
      throw bad("It is already leaving.");
    return input;
  }),
  stop: userProcedure
    .input(z.object({ ids: z.array(z.string()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      let stopped = 0;
      for (const id of input.ids) {
        const run = await findRun(ctx.db, ctx.user.id, id);
        if (run && (await finishRun(ctx.db, run, "stopped"))) stopped++;
      }
      return { stopped };
    }),
});
