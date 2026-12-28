import { TRPCError } from "@trpc/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { aiStatus, chatModel, embedder } from "../ai/model";
import { sortThread } from "../ai/write";
import { mailbox, message, thread } from "../db/schema";
import { env, sampleMailboxEnabled } from "../env";
import { findMailbox, ownedBy } from "../mail/access";
import { cancelQueued, discardDraft, listOutgoing, queueDraft, saveDraft } from "../mail/outbox";
import { createSampleMailbox } from "../mail/sample";
import { searchMail } from "../mail/search";
import { countThreads, getThread, listThreads, threadViews, updateThreads } from "../mail/threads";
import { publicProcedure, router, userProcedure } from "./trpc";

const person = z.object({ name: z.string().max(200), address: z.email() });
const missing = (what: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `That ${what} no longer exists.` });

export const appRouter = router({
  /** What a visitor may know before signing in. */
  welcome: publicProcedure.query(() => ({ sampleMailbox: sampleMailboxEnabled() })),

  mailboxes: userProcedure.query(({ ctx }) =>
    ctx.db
      .select({
        id: mailbox.id,
        provider: mailbox.provider,
        address: mailbox.address,
        name: mailbox.name,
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

  removeMailbox: userProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const box = await findMailbox(ctx.db, ctx.user.id, input.id);
      if (!box) throw missing("mailbox");
      // Threads, messages, attachments and drafts are deleted with it.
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

  sortWithAi: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const model = chatModel();
    if (!model)
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No AI model is connected." });
    const found = await getThread(ctx.db, ctx.user.id, input.id);
    if (!found) throw missing("conversation");
    const box = await findMailbox(ctx.db, ctx.user.id, found.mailboxId);
    if (!box) throw missing("mailbox");
    const { lane, ...rest } = await sortThread(model, found, box);
    const byPerson = found.sortedBy === "person";
    await ctx.db
      .update(thread)
      .set({ ...rest, ...(!byPerson && { lane, sortedBy: "model" as const }) })
      .where(eq(thread.id, found.id));
    return { lane: byPerson ? found.lane : lane, ...rest };
  }),

  search: userProcedure
    .input(z.object({ query: z.string().max(300) }))
    .query(async ({ ctx, input }) => {
      const hits = await searchMail(ctx.db, ctx.user.id, input.query, { embed: embedder() });
      return hits.map(({ text: _, ...hit }) => hit);
    }),

  contacts: userProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        name: sql<string>`max(${message.from}->>'name')`,
        address: sql<string>`${message.from}->>'address'`,
      })
      .from(message)
      .innerJoin(thread, eq(thread.id, message.threadId))
      .where(sql`${ownedBy(ctx.db, ctx.user.id, thread.mailboxId)} and not ${message.outgoing}`)
      .groupBy(sql`${message.from}->>'address'`)
      .orderBy(sql`count(*) desc`)
      .limit(500);
    return rows;
  }),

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
