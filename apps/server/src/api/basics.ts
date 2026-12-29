import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { lessonsFor, saveLessons } from "../ai/lessons";
import { savedText } from "../db/schema";
import { boxesFor, findMailbox } from "../mail/access";
import { leaveLists, listLeft, listNewsletters } from "../mail/newsletters";
import { findOlder } from "../mail/older";
import { missing, userProcedure } from "./trpc";

const byId = z.object({ id: z.string() });
const view = z.object({ mailboxId: z.string().optional() });

export const basicRoutes = {
  /** Texts to use again and again. */
  savedTexts: userProcedure.query(({ ctx }) =>
    ctx.db
      .select({
        id: savedText.id,
        name: savedText.name,
        subject: savedText.subject,
        html: savedText.html,
        uses: savedText.uses,
      })
      .from(savedText)
      .where(eq(savedText.userId, ctx.user.id))
      .orderBy(sql`${savedText.uses} desc`, asc(savedText.name)),
  ),
  /** With an ID it changes that one. Without, a text with the same name is replaced. */
  saveText: userProcedure
    .input(
      z.object({
        id: z.string().optional(),
        name: z.string().trim().min(1).max(80),
        subject: z.string().trim().max(500).default(""),
        html: z.string().min(1).max(100_000),
      }),
    )
    .mutation(async ({ ctx, input: { id, ...values } }) => {
      const now = { ...values, updatedAt: new Date() };
      const [saved] = id
        ? await ctx.db
            .update(savedText)
            .set(now)
            .where(and(eq(savedText.id, id), eq(savedText.userId, ctx.user.id)))
            .returning({ id: savedText.id })
        : await ctx.db
            .insert(savedText)
            .values({ userId: ctx.user.id, ...now })
            .onConflictDoUpdate({ target: [savedText.userId, savedText.name], set: now })
            .returning({ id: savedText.id });
      if (!saved) throw missing("text");
      return saved;
    }),
  usedText: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    await ctx.db
      .update(savedText)
      .set({ uses: sql`${savedText.uses} + 1` })
      .where(and(eq(savedText.id, input.id), eq(savedText.userId, ctx.user.id)));
    return { id: input.id };
  }),
  removeText: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const [gone] = await ctx.db
      .delete(savedText)
      .where(and(eq(savedText.id, input.id), eq(savedText.userId, ctx.user.id)))
      .returning({ id: savedText.id });
    if (!gone) throw missing("text");
    return gone;
  }),

  /** Senders of newsletters and offers, the ones that send most first. */
  newsletters: userProcedure
    .input(view.optional())
    .query(({ ctx, input }) => listNewsletters(ctx.db, ctx.user.id, input?.mailboxId)),
  /** The ones they left, and how it went. */
  leftNewsletters: userProcedure.query(({ ctx }) => listLeft(ctx.db, ctx.user.id)),
  leaveNewsletters: userProcedure
    .input(
      z.object({
        senders: z
          .array(
            z.object({
              address: z.string().max(320),
              mailboxId: z.string(),
              name: z.string().max(200).optional(),
            }),
          )
          .min(1)
          .max(300),
        old: z.enum(["keep", "done", "trash"]),
      }),
    )
    .mutation(({ ctx, input }) => leaveLists(ctx.db, ctx.user.id, input.senders, input.old)),

  /** Asks the mail services for older mail that is not kept here, and brings in what fits. */
  findOlder: userProcedure
    .input(view.extend({ query: z.string().trim().min(2).max(300) }))
    .mutation(({ ctx, input }) => findOlder(ctx.db, ctx.user.id, input)),

  /** What this person keeps changing in texts that were written for them, by mailbox. */
  lessons: userProcedure.query(async ({ ctx }) => {
    const boxes = await boxesFor(ctx.db, ctx.user.id, "answer");
    const found = await lessonsFor(
      ctx.db,
      ctx.user.id,
      boxes.map((box) => box.id),
    );
    return [...found].map(([mailboxId, text]) => ({ mailboxId, text }));
  }),
  saveLessons: userProcedure
    .input(z.object({ mailboxId: z.string(), text: z.string().max(1500) }))
    .mutation(async ({ ctx, input }) => {
      if (!(await findMailbox(ctx.db, ctx.user.id, input.mailboxId, "answer")))
        throw missing("mailbox");
      await saveLessons(ctx.db, ctx.user.id, input.mailboxId, input.text);
      return { mailboxId: input.mailboxId };
    }),
};
