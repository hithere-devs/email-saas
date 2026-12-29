import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { writerFor } from "../ai/autopilot";
import { isTimeZone } from "../ai/clock";
import { aiStatus, chatModel, embedder } from "../ai/model";
import { compileRule, composeMessage, matchRule, RuleProblem } from "../ai/prepare";
import { forPerson } from "../ai/priority";
import { signUpsOpen } from "../auth";
import { mailbox, mailboxColors, mailConnection, rule, thread } from "../db/schema";
import { env, googleEnabled, sampleMailboxEnabled } from "../env";
import { featureRoutes } from "../features/routes";
import { forgetAccess } from "../features/services/connect";
import { GmailError } from "../gmail/client";
import { ConnectProblem, connectGmail, revokeGoogle } from "../gmail/connect";
import { boxesFor, findMailbox, may, updateMailbox } from "../mail/access";
import {
  describeAction,
  listActivity,
  listRules,
  ruleOf,
  saveRule,
  undoActivity,
} from "../mail/autopilot-rules";
import { listContacts } from "../mail/contacts";
import { removeFile } from "../mail/files";
import { setNotice } from "../mail/notices";
import { keepMore } from "../mail/older";
import {
  cancelQueued,
  discardDraft,
  findDraft,
  listOutgoing,
  queueDraft,
  saveDraft,
  TooLarge,
  withFiles,
} from "../mail/outbox";
import { getPreferences, updatePreferences } from "../mail/preferences";
import { trackingWay } from "../mail/relay";
import { createSampleMailbox } from "../mail/sample";
import { receiveSample } from "../mail/sample-new";
import { searchMail } from "../mail/search";
import { countSent, listSent, sentFilters } from "../mail/sent";
import {
  countFolders,
  countThreads,
  getThread,
  listThreads,
  recentInbox,
  threadViews,
  updateThreads,
} from "../mail/threads";
import { answerThread, countUnprepared, getToday } from "../mail/today";
import { canTrack, latestNews, trackingNews } from "../mail/tracking";
import { agentRoutes } from "./agent";
import { basicRoutes } from "./basics";
import { missing, publicProcedure, router, userProcedure } from "./trpc";

const person = z.object({ name: z.string().max(200), address: z.email() });

const sendTime = z
  .date()
  .refine((at) => at.getTime() < Date.now() + 366 * 86_400_000, "Pick a time within a year.");
function tooLarge(error: unknown): never {
  if (error instanceof TooLarge)
    throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: error.message });
  throw error;
}
function needsModel() {
  const model = chatModel();
  if (!model)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No AI model is connected." });
  return model;
}
/** The mailbox in view. Left out, it means all of them together. */
const view = z.object({ mailboxId: z.string().optional() });

function modelFailed(cause: unknown) {
  console.error("AI request failed:", cause);
  return new TRPCError({
    code: "BAD_GATEWAY",
    message: "The AI model did not answer. Check that it is running, then try again.",
  });
}

export const appRouter = router({
  ...agentRoutes,
  ...basicRoutes,
  ...featureRoutes,

  /** What a visitor may know before signing in. */
  welcome: publicProcedure.query(async () => {
    const signUps = await signUpsOpen();
    return { sampleMailbox: sampleMailboxEnabled() && signUps, google: googleEnabled(), signUps };
  }),

  /** Every mailbox they may use, their own and the ones shared with them. */
  mailboxes: userProcedure.query(async ({ ctx }) => {
    const boxes = await boxesFor(ctx.db, ctx.user.id);
    const connections = boxes.length
      ? await ctx.db
          .select({
            id: mailConnection.mailboxId,
            name: mailConnection.name,
            problem: mailConnection.problem,
          })
          .from(mailConnection)
          .where(
            inArray(
              mailConnection.mailboxId,
              boxes.map((box) => box.id),
            ),
          )
      : [];
    const connection = new Map(connections.map((c) => [c.id, c]));
    return boxes.map((box) => ({
      id: box.id,
      provider: box.provider,
      address: box.address,
      name: box.name,
      syncState: box.syncState,
      syncedAt: box.syncedAt,
      importedThreads: box.importedThreads,
      label: box.label,
      color: box.color,
      inCombined: box.inCombined,
      archiveOnDone: box.archiveOnDone,
      /** Days of older mail that are kept here. 0 means all of it. */
      importDays: box.importDays ?? env().IMPORT_DAYS,
      autopilotOn: box.autopilotOn,
      followUpDays: box.followUpDays,
      // What the owner wrote about themselves is only for those who look after the mailbox.
      style: box.right === "own" || box.right === "manage" ? box.style : "",
      styleBy: box.styleBy,
      about: box.right === "own" || box.right === "manage" ? box.about : "",
      signature: box.signature,
      failing: box.syncFailures >= 3,
      right: box.right,
      shared: box.share !== null,
      ownerName: box.ownerName,
      /** For mailboxes that are not Gmail: the name of the service, and what is wrong with it. */
      service: connection.get(box.id)?.name ?? null,
      problem: connection.get(box.id)?.problem ?? null,
    }));
  }),
  addSampleMailbox: userProcedure
    .input(z.object({ another: z.boolean().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      if (!sampleMailboxEnabled())
        throw new TRPCError({ code: "FORBIDDEN", message: "Sample mail is turned off here." });
      const samples = await ctx.db
        .select({ id: mailbox.id })
        .from(mailbox)
        .where(and(eq(mailbox.userId, ctx.user.id), eq(mailbox.provider, "sample")))
        .orderBy(mailbox.createdAt);
      const have = input?.another ? samples[1] : samples[0];
      const id =
        have?.id ??
        (await createSampleMailbox(ctx.db, ctx.user.id, { another: samples.length > 0 }));
      return { id };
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
    .input(
      z
        .object({
          label: z.string().trim().min(1).max(24),
          color: z.enum(mailboxColors),
          inCombined: z.boolean(),
          archiveOnDone: z.boolean(),
          autopilotOn: z.boolean(),
          followUpDays: z.number().int().min(1).max(10),
          style: z.string().max(2000),
          about: z.string().max(2000),
          signature: z.string().max(1000),
          importDays: z.union([z.literal(0), z.literal(90), z.literal(365), z.literal(1095)]),
        })
        .partial()
        .extend({ id: z.string() }),
    )
    .mutation(async ({ ctx, input: { id, ...patch } }) => {
      if (!Object.keys(patch).length || !(await updateMailbox(ctx.db, ctx.user.id, id, patch)))
        throw missing("mailbox");
      if (patch.importDays !== undefined) {
        const box = await findMailbox(ctx.db, ctx.user.id, id, "manage");
        if (box) await keepMore(ctx.db, box);
      }
      return { id };
    }),

  preferences: userProcedure.query(({ ctx }) => getPreferences(ctx.db, ctx.user.id)),

  updatePreferences: userProcedure
    .input(
      z
        .object({
          undoSeconds: z.union([z.literal(0), z.literal(10), z.literal(30), z.literal(60)]),
          defaultMailboxId: z.string().nullable(),
          trackByDefault: z.boolean(),
          tellOpens: z.boolean(),
          remoteImages: z.enum(["ask", "always"]),
          afterFinish: z.enum(["next", "list"]),
          timeZone: z.string().max(60).refine(isTimeZone),
          agentAsks: z.enum(["always", "sending", "never"]),
          sendPerDay: z.number().int().min(1).max(2000),
          sendFromHour: z.number().int().min(0).max(23),
          sendToHour: z.number().int().min(1).max(24),
          sendWeekends: z.boolean(),
          agentChecks: z.boolean(),
          agentTokens: z.number().int().min(0).max(100_000_000),
          learnEdits: z.boolean(),
        })
        .partial()
        .refine((patch) => Object.keys(patch).length > 0)
        .refine(
          (p) => (p.sendFromHour === undefined) === (p.sendToHour === undefined),
          "Give both hours together.",
        )
        .refine(
          (p) => (p.sendFromHour ?? 0) < (p.sendToHour ?? 24),
          "The day ends before it starts.",
        ),
    )
    .mutation(async ({ ctx, input }) => {
      if (!(await updatePreferences(ctx.db, ctx.user.id, input))) throw missing("mailbox");
      return { ok: true };
    }),

  removeMailbox: userProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const box = await findMailbox(ctx.db, ctx.user.id, input.id);
      if (!box) throw missing("mailbox");
      if (box.provider === "gmail") await revokeGoogle(ctx.db, box);
      else await forgetAccess(ctx.db, box);
      // Threads, messages, attachments and drafts are deleted with it. The mail service keeps its
      // own copy.
      await ctx.db.delete(mailbox).where(eq(mailbox.id, box.id));
      return { id: box.id };
    }),

  counts: userProcedure
    .input(view.optional())
    .query(({ ctx, input }) => countThreads(ctx.db, ctx.user.id, input?.mailboxId)),

  folders: userProcedure
    .input(view.optional())
    .query(({ ctx, input }) => countFolders(ctx.db, ctx.user.id, input?.mailboxId)),

  threads: userProcedure
    .input(
      view.extend({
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
            status: z.enum(["inbox", "done", "trash", "spam"]),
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
        .where(and(eq(thread.id, input.id), may(ctx.user.id, "answer", thread.mailboxId)))
        .returning({ id: thread.id });
      if (!found) throw missing("conversation");
      return found;
    }),

  today: userProcedure.input(view.optional()).query(async ({ ctx, input }) => {
    const reading = Boolean(chatModel());
    const mailboxId = input?.mailboxId;
    const [mail, preparing] = await Promise.all([
      getToday(ctx.db, ctx.user.id, { reading, mailboxId }),
      reading ? countUnprepared(ctx.db, ctx.user.id, mailboxId) : 0,
    ]);
    return { ...mail, preparing };
  }),

  /** Puts an important notice on the shelf, removes it, or brings it back. */
  setNotice: userProcedure
    .input(z.object({ threadId: z.string(), state: z.enum(["new", "shelf", "gone"]) }))
    .mutation(async ({ ctx, input }) => {
      if (!(await setNotice(ctx.db, ctx.user.id, input.threadId, input.state)))
        throw missing("notice");
      return { threadId: input.threadId };
    }),

  answer: userProcedure
    .input(
      z.object({
        threadId: z.string(),
        text: z.string().trim().min(1).max(50_000),
        track: z.boolean().optional(),
        fileIds: z.array(z.string()).max(20).optional(),
        /** What the AI had written, when the person changed it. */
        written: z.string().max(50_000).optional(),
        sendAt: sendTime.optional(),
        /** What happens when nobody answers. Left out, the settings decide. */
        followUp: z
          .object({
            planId: z.string().nullable(),
            mode: z.enum(["ask", "draft", "send"]).optional(),
          })
          .nullish(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const queued = await answerThread(ctx.db, ctx.user.id, input).catch(tooLarge);
      if (!queued) throw missing("conversation");
      return queued;
    }),

  autopilot: userProcedure.input(view.optional()).query(async ({ ctx, input }) => {
    const mailboxId = input?.mailboxId;
    const model = aiStatus().chat;
    const [rules, activity, preparing] = await Promise.all([
      listRules(ctx.db, ctx.user.id, mailboxId),
      listActivity(ctx.db, ctx.user.id, mailboxId),
      model ? countUnprepared(ctx.db, ctx.user.id, mailboxId) : 0,
    ]);
    return {
      model,
      preparing,
      activity,
      rules: rules.map((r) => ({
        id: r.id,
        mailboxId: r.mailboxId,
        text: r.text,
        fromAddress: r.fromAddress,
        action: r.action,
        actionLabel: describeAction(r.action),
        enabled: r.enabled,
        uses: r.uses,
      })),
    };
  }),

  previewRule: userProcedure
    .input(view.extend({ text: z.string().trim().min(3).max(300) }))
    .mutation(async ({ ctx, input }) => {
      const model = needsModel();
      const contacts = await listContacts(ctx.db, ctx.user.id, input.mailboxId);
      const rule = await forPerson(() =>
        compileRule(model, input.text, contacts.slice(0, 100)),
      ).catch((error) => {
        if (error instanceof RuleProblem)
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw modelFailed(error);
      });
      const recent = await recentInbox(ctx.db, ctx.user.id, input.mailboxId);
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
        mailboxId: z.string().nullish(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const saved = await saveRule(ctx.db, ctx.user.id, input);
      if (!saved) throw missing("mailbox");
      return saved;
    }),

  updateRule: userProcedure
    .input(z.object({ id: z.string(), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const [saved] = await ctx.db
        .update(rule)
        .set({ enabled: input.enabled })
        .where(and(eq(rule.id, input.id), ruleOf(ctx.user.id)))
        .returning({ id: rule.id });
      if (!saved) throw missing("rule");
      return saved;
    }),

  deleteRule: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const [gone] = await ctx.db
      .delete(rule)
      .where(and(eq(rule.id, input.id), ruleOf(ctx.user.id)))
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

  receiveSample: userProcedure.input(view.optional()).mutation(async ({ ctx, input }) => {
    const received = await receiveSample(ctx.db, ctx.user.id, { mailboxId: input?.mailboxId });
    if (!received) throw missing("sample mailbox");
    return received;
  }),

  composeWithAi: userProcedure
    .input(view.extend({ instruction: z.string().trim().min(3).max(1000) }))
    .mutation(async ({ ctx, input }) => {
      const model = needsModel();
      const box = await findMailbox(ctx.db, ctx.user.id, input.mailboxId, "answer");
      if (!box) throw missing("mailbox");
      const contacts = await listContacts(ctx.db, ctx.user.id);
      const me = await writerFor(ctx.db, { ...box, userId: ctx.user.id });
      return forPerson(() =>
        composeMessage(model, input.instruction, me, contacts.slice(0, 100)),
      ).catch((error) => {
        throw modelFailed(error);
      });
    }),

  search: userProcedure
    .input(view.extend({ query: z.string().max(300) }))
    .query(async ({ ctx, input }) => {
      const hits = await searchMail(ctx.db, ctx.user.id, input.query, {
        embed: embedder(),
        mailboxId: input.mailboxId,
      });
      return hits.map(({ text: _, ...hit }) => hit);
    }),

  contacts: userProcedure.query(({ ctx }) => listContacts(ctx.db, ctx.user.id)),

  outgoing: userProcedure
    .input(view.optional())
    .query(({ ctx, input }) => listOutgoing(ctx.db, ctx.user.id, input?.mailboxId)),

  /** One draft or planned email as it is now. Null once it is gone or sent. */
  draft: userProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const found = await findDraft(ctx.db, ctx.user.id, input.id);
    if (!found || !["draft", "held", "queued", "failed"].includes(found.status)) return null;
    return withFiles(ctx.db, ctx.user.id, found);
  }),

  removeFile: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    if (!(await removeFile(ctx.db, ctx.user.id, input.id))) throw missing("file");
    return { id: input.id };
  }),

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
        fileIds: z.array(z.string()).max(20).default([]),
        written: z.string().max(50_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const saved = await saveDraft(ctx.db, ctx.user.id, input).catch(tooLarge);
      if (!saved) throw missing("draft");
      return saved;
    }),

  send: userProcedure
    .input(z.object({ id: z.uuid(), sendAt: sendTime.optional() }))
    .mutation(async ({ ctx, input }) => {
      const draft = await findDraft(ctx.db, ctx.user.id, input.id);
      if (!draft) throw missing("draft");
      if (!draft.to.length)
        throw new TRPCError({ code: "BAD_REQUEST", message: "Add someone to send this to." });
      const queued = await queueDraft(ctx.db, ctx.user.id, input.id, input.sendAt);
      if (!queued) throw missing("draft");
      // Held means someone else has to say yes first. The time is then when it would have left.
      return { id: queued.id, sendAt: queued.leavesAt, held: queued.status === "held" };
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

  /** Every sent email with what is known about it: arrived, opened, clicked, answered. */
  sent: userProcedure
    .input(
      view.extend({
        filter: z.enum(sentFilters).default("all"),
        cursor: z.object({ at: z.date(), id: z.string() }).nullish(),
      }),
    )
    .query(({ ctx, input }) => listSent(ctx.db, ctx.user.id, input)),
  /** The same in numbers, for the last 30 days. */
  sentCounts: userProcedure
    .input(view.optional())
    .query(({ ctx, input }) => countSent(ctx.db, ctx.user.id, input?.mailboxId)),
  /** Opens and clicks after a number, to say so as they happen. Without one: only the latest number. */
  sentNews: userProcedure
    .input(z.object({ since: z.number().int().nullable() }))
    .query(async ({ ctx, input }) => {
      if (input.since === null) return { last: await latestNews(ctx.db, ctx.user.id), news: [] };
      const news = await trackingNews(ctx.db, ctx.user.id, input.since);
      return { last: news.at(-1)?.id ?? input.since, news };
    }),

  /** What this server has been set up to do. */
  server: userProcedure.query(async ({ ctx }) => ({
    ...aiStatus(),
    canTrack: canTrack(),
    tracking: await trackingWay(ctx.db),
  })),
});

export type AppRouter = typeof appRouter;
