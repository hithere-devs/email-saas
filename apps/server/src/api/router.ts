import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { writerFor } from "../ai/autopilot";
import { isTimeZone } from "../ai/clock";
import { aiStatus, chatModel, embedder } from "../ai/model";
import { compileRule, composeMessage, matchRule, RuleProblem } from "../ai/prepare";
import { forPerson } from "../ai/priority";
import type { Db } from "../db";
import { mailbox, rule, thread } from "../db/schema";
import { env, googleEnabled, sampleMailboxEnabled } from "../env";
import { GmailError } from "../gmail/client";
import { ConnectProblem, connectGmail, revokeGoogle } from "../gmail/connect";
import { findMailbox, ownedBy, setArchiveOnDone } from "../mail/access";
import {
  describeAction,
  getAutopilot,
  listActivity,
  listRules,
  saveRule,
  undoActivity,
  updateAutopilot,
} from "../mail/autopilot-rules";
import { listContacts } from "../mail/contacts";
import { cancelQueued, discardDraft, listOutgoing, queueDraft, saveDraft } from "../mail/outbox";
import { createSampleMailbox } from "../mail/sample";
import { receiveSample } from "../mail/sample-new";
import { searchMail } from "../mail/search";
import {
  countThreads,
  getThread,
  listThreads,
  recentInbox,
  threadViews,
  updateThreads,
} from "../mail/threads";
import { answerThread, countUnprepared, getToday } from "../mail/today";
import { publicProcedure, router, userProcedure } from "./trpc";

const person = z.object({ name: z.string().max(200), address: z.email() });
const missing = (what: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `That ${what} no longer exists.` });

function needsModel() {
  const model = chatModel();
  if (!model)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No AI model is connected." });
  return model;
}
const isReading = async (db: Db, userId: string) =>
  Boolean(chatModel()) && (await getAutopilot(db, userId)).enabled;
/** How many conversations autopilot is still going to read. */
const preparingCount = async (db: Db, userId: string) =>
  (await isReading(db, userId)) ? countUnprepared(db, userId) : 0;
function modelFailed(cause: unknown) {
  console.error("AI request failed:", cause);
  return new TRPCError({
    code: "BAD_GATEWAY",
    message: "The AI model did not answer. Check that it is running, then try again.",
  });
}

export const appRouter = router({
  /** What a visitor may know before signing in. */
  welcome: publicProcedure.query(() => ({
    sampleMailbox: sampleMailboxEnabled(),
    google: googleEnabled(),
  })),

  mailboxes: userProcedure.query(({ ctx }) =>
    ctx.db
      .select({
        id: mailbox.id,
        provider: mailbox.provider,
        address: mailbox.address,
        name: mailbox.name,
        syncState: mailbox.syncState,
        syncedAt: mailbox.syncedAt,
        importedThreads: mailbox.importedThreads,
        archiveOnDone: mailbox.archiveOnDone,
        failing: sql<boolean>`${mailbox.syncFailures} >= 3`,
      })
      .from(mailbox)
      .where(eq(mailbox.userId, ctx.user.id))
      .orderBy(mailbox.createdAt),
  ),

  addSampleMailbox: userProcedure.mutation(async ({ ctx }) => {
    if (!sampleMailboxEnabled())
      throw new TRPCError({ code: "FORBIDDEN", message: "Sample mail is turned off here." });
    const existing = await findMailbox(ctx.db, ctx.user.id);
    return { id: existing?.id ?? (await createSampleMailbox(ctx.db, ctx.user.id)) };
  }),

  /** Called after Google sends the person back. */
  connectGmail: userProcedure.mutation(async ({ ctx }) => {
    try {
      return await connectGmail(ctx.db, ctx.user.id);
    } catch (error) {
      if (error instanceof ConnectProblem)
        throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
      console.error("Connecting Gmail failed:", error);
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message:
          error instanceof GmailError && error.status === 403
            ? "Google refused. Check that the Gmail API is turned on for this app in the Google console."
            : "Gmail did not answer. Try again in a moment.",
      });
    }
  }),

  updateMailbox: userProcedure
    .input(z.object({ id: z.string(), archiveOnDone: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await setArchiveOnDone(ctx.db, ctx.user.id, input.id, input.archiveOnDone)))
        throw missing("mailbox");
      return { id: input.id };
    }),

  removeMailbox: userProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const box = await findMailbox(ctx.db, ctx.user.id, input.id);
      if (!box) throw missing("mailbox");
      if (box.provider === "gmail") await revokeGoogle(ctx.db, box);
      // Threads, messages, attachments and drafts are deleted with it. Gmail keeps its own copy.
      await ctx.db.delete(mailbox).where(eq(mailbox.id, box.id));
      return { id: box.id };
    }),

  counts: userProcedure.query(({ ctx }) => countThreads(ctx.db, ctx.user.id)),

  threads: userProcedure
    .input(
      z.object({
        view: z.enum(threadViews),
        cursor: z.object({ at: z.date(), id: z.string() }).nullish(),
      }),
    )
    .query(({ ctx, input }) => listThreads(ctx.db, ctx.user.id, input)),

  thread: userProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const found = await getThread(ctx.db, ctx.user.id, input.id);
    if (!found) throw missing("conversation");
    return found;
  }),

  updateThreads: userProcedure
    .input(
      z.object({
        ids: z.array(z.string()).min(1).max(200),
        patch: z
          .object({
            status: z.enum(["inbox", "done", "trash"]),
            unread: z.boolean(),
            starred: z.boolean(),
            snoozedUntil: z.date().nullable(),
            lane: z.enum(["reply", "waiting", "read", "rest"]),
            labels: z.array(z.string().trim().min(1).max(40)).max(20),
          })
          .partial(),
      }),
    )
    .mutation(({ ctx, input }) => updateThreads(ctx.db, ctx.user.id, input.ids, input.patch)),

  /** Asks autopilot to read a conversation again. */
  prepareAgain: userProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      needsModel();
      const [found] = await ctx.db
        .update(thread)
        .set({ preparedAt: null, prepareClaimedAt: null, prepareAttempts: 0 })
        .where(and(eq(thread.id, input.id), ownedBy(ctx.db, ctx.user.id, thread.mailboxId)))
        .returning({ id: thread.id });
      if (!found) throw missing("conversation");
      return found;
    }),

  today: userProcedure.query(async ({ ctx }) => {
    const reading = await isReading(ctx.db, ctx.user.id);
    const [mail, preparing] = await Promise.all([
      getToday(ctx.db, ctx.user.id, { reading }),
      reading ? countUnprepared(ctx.db, ctx.user.id) : 0,
    ]);
    return { ...mail, preparing };
  }),

  answer: userProcedure
    .input(
      z.object({
        threadId: z.string(),
        text: z.string().trim().min(1).max(50_000),
        track: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const queued = await answerThread(ctx.db, ctx.user.id, input);
      if (!queued) throw missing("conversation");
      return queued;
    }),

  autopilot: userProcedure.query(async ({ ctx }) => {
    const [settings, rules, activity, preparing] = await Promise.all([
      getAutopilot(ctx.db, ctx.user.id),
      listRules(ctx.db, ctx.user.id),
      listActivity(ctx.db, ctx.user.id),
      preparingCount(ctx.db, ctx.user.id),
    ]);
    const { enabled, followUpDays, style, styleBy, about, timeZone } = settings;
    return {
      enabled,
      followUpDays,
      style,
      styleBy,
      about,
      timeZone,
      model: aiStatus().chat,
      preparing,
      activity,
      rules: rules.map((r) => ({
        id: r.id,
        text: r.text,
        fromAddress: r.fromAddress,
        action: r.action,
        actionLabel: describeAction(r.action),
        enabled: r.enabled,
        uses: r.uses,
      })),
    };
  }),

  updateAutopilot: userProcedure
    .input(
      z
        .object({
          enabled: z.boolean(),
          followUpDays: z.number().int().min(1).max(30),
          style: z.string().max(2000),
          about: z.string().max(2000),
          timeZone: z.string().max(60).refine(isTimeZone),
        })
        .partial()
        .refine((patch) => Object.keys(patch).length > 0),
    )
    .mutation(async ({ ctx, input }) => {
      await updateAutopilot(ctx.db, ctx.user.id, input);
      return { ok: true };
    }),

  previewRule: userProcedure
    .input(z.object({ text: z.string().trim().min(3).max(300) }))
    .mutation(async ({ ctx, input }) => {
      const model = needsModel();
      const contacts = await listContacts(ctx.db, ctx.user.id);
      const rule = await forPerson(() =>
        compileRule(model, input.text, contacts.slice(0, 100)),
      ).catch((error) => {
        if (error instanceof RuleProblem)
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw modelFailed(error);
      });
      const recent = await recentInbox(ctx.db, ctx.user.id);
      const matches = rule.fromAddress
        ? recent.filter((t) => t.people.some((p) => p.address === rule.fromAddress))
        : (
            await forPerson(() =>
              matchRule(
                model,
                rule.text,
                recent.map((t) => ({
                  from: t.people[0] ?? { name: "", address: "" },
                  subject: t.subject,
                  gist: t.summary ?? t.snippet,
                })),
              ),
            ).catch((error) => {
              throw modelFailed(error);
            })
          ).flatMap((index) => recent[index] ?? []);
      return {
        rule: { ...rule, actionLabel: describeAction(rule.action) },
        matches: matches.map(({ id, subject, people, lastMessageAt }) => ({
          id,
          subject,
          people,
          lastMessageAt,
        })),
      };
    }),

  saveRule: userProcedure
    .input(
      z.object({
        text: z.string().trim().min(3).max(300),
        fromAddress: z.email().nullable(),
        action: z
          .object({
            status: z.literal("done"),
            lane: z.enum(["reply", "waiting", "read", "rest"]),
            starred: z.literal(true),
            label: z.string().trim().min(1).max(40),
          })
          .partial()
          .refine((action) => Object.keys(action).length > 0),
        applyTo: z.array(z.string()).max(200),
      }),
    )
    .mutation(({ ctx, input }) => saveRule(ctx.db, ctx.user.id, input)),

  updateRule: userProcedure
    .input(z.object({ id: z.string(), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const [saved] = await ctx.db
        .update(rule)
        .set({ enabled: input.enabled })
        .where(and(eq(rule.id, input.id), eq(rule.userId, ctx.user.id)))
        .returning({ id: rule.id });
      if (!saved) throw missing("rule");
      return saved;
    }),

  deleteRule: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const [gone] = await ctx.db
      .delete(rule)
      .where(and(eq(rule.id, input.id), eq(rule.userId, ctx.user.id)))
      .returning({ id: rule.id });
    if (!gone) throw missing("rule");
    return gone;
  }),

  undoActivity: userProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await undoActivity(ctx.db, ctx.user.id, input.id))) throw missing("change");
      return { id: input.id };
    }),

  receiveSample: userProcedure.mutation(async ({ ctx }) => {
    const received = await receiveSample(ctx.db, ctx.user.id);
    if (!received) throw missing("sample mailbox");
    return received;
  }),

  composeWithAi: userProcedure
    .input(z.object({ instruction: z.string().trim().min(3).max(1000) }))
    .mutation(async ({ ctx, input }) => {
      const model = needsModel();
      const box = await findMailbox(ctx.db, ctx.user.id);
      if (!box) throw missing("mailbox");
      const contacts = await listContacts(ctx.db, ctx.user.id);
      const me = await writerFor(ctx.db, box);
      return forPerson(() =>
        composeMessage(model, input.instruction, me, contacts.slice(0, 100)),
      ).catch((error) => {
        throw modelFailed(error);
      });
    }),

  search: userProcedure
    .input(z.object({ query: z.string().max(300) }))
    .query(async ({ ctx, input }) => {
      const hits = await searchMail(ctx.db, ctx.user.id, input.query, { embed: embedder() });
      return hits.map(({ text: _, ...hit }) => hit);
    }),

  contacts: userProcedure.query(({ ctx }) => listContacts(ctx.db, ctx.user.id)),

  outgoing: userProcedure.query(({ ctx }) => listOutgoing(ctx.db, ctx.user.id)),

  saveDraft: userProcedure
    .input(
      z.object({
        id: z.uuid(),
        mailboxId: z.string(),
        threadId: z.string().nullish(),
        to: z.array(person).max(100),
        cc: z.array(person).max(100),
        bcc: z.array(person).max(100),
        subject: z.string().max(500),
        html: z.string().max(500_000),
        track: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const saved = await saveDraft(ctx.db, ctx.user.id, input);
      if (!saved) throw missing("draft");
      return saved;
    }),

  send: userProcedure
    .input(z.object({ id: z.uuid(), sendAt: z.date().optional() }))
    .mutation(async ({ ctx, input }) => {
      const draft = (await listOutgoing(ctx.db, ctx.user.id)).find((d) => d.id === input.id);
      if (!draft) throw missing("draft");
      if (!draft.to.length)
        throw new TRPCError({ code: "BAD_REQUEST", message: "Add someone to send this to." });
      const queued = await queueDraft(ctx.db, ctx.user.id, input.id, input.sendAt);
      if (!queued) throw missing("draft");
      return queued;
    }),

  unsend: userProcedure.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    const draft = await cancelQueued(ctx.db, ctx.user.id, input.id);
    if (!draft) throw new TRPCError({ code: "CONFLICT", message: "Too late, it has been sent." });
    return draft;
  }),

  discardDraft: userProcedure.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    const gone = await discardDraft(ctx.db, ctx.user.id, input.id);
    if (!gone) throw missing("draft");
    return gone;
  }),

  /** What this server has been set up to do. */
  server: userProcedure.query(() => ({
    ...aiStatus(),
    // Other people's mail apps cannot reach an address that only exists on this computer.
    canTrack: !/^(localhost|127\.|\[?::1|0\.0\.0\.0)/.test(new URL(env().APP_URL).hostname),
  })),
});

export type AppRouter = typeof appRouter;
