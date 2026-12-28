import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { missing, router, userProcedure } from "../../api/trpc";
import { getFeature } from "../settings";
import {
  aboutFile,
  documentStats,
  forget,
  openDocument,
  outline,
  ownDocument,
  partsOf,
} from "./documents";
import { findInside, searchFiles } from "./search";

const source = z.union([z.object({ attachmentId: z.string() }), z.object({ fileId: z.string() })]);
/** Everything here stops at once when the person turns it off. */
const whileOn = userProcedure.use(async ({ ctx, next }) => {
  const { on, settings } = await getFeature(ctx.db, ctx.user.id, "documents");
  if (!on)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Reading files is turned off." });
  return next({ ctx: { ...ctx, settings } });
});

export const documentsRoutes = router({
  /** Opens a file and says what is in it. Reads it first when nobody did. */
  look: whileOn
    .input(z.object({ source, again: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const about = await aboutFile(ctx.db, ctx.user.id, input.source);
      const found = await openDocument(ctx.db, ctx.user.id, input.source, ctx.settings, {
        again: input.again,
      });
      if (!found || !about) throw missing("file");
      const { id, state, kind, total, cut, note, problem, readAt } = found;
      return {
        id,
        name: about.name,
        kind,
        total,
        cut,
        note,
        problem: state === "ready" ? null : (problem ?? "This file could not be read."),
        readAt,
        threadId: about.threadId,
        mailboxId: about.mailboxId,
        subject: about.subject,
        parts: state === "ready" ? await outline(ctx.db, id) : [],
      };
    }),

  /** The contents of some parts, a few at a time, so a long file opens at once. */
  parts: whileOn
    .input(
      z.object({
        id: z.string(),
        from: z.number().int().min(0),
        count: z.number().int().min(1).max(20).default(5),
      }),
    )
    .query(async ({ ctx, input }) => {
      if (!(await ownDocument(ctx.db, ctx.user.id, input.id))) throw missing("file");
      return partsOf(ctx.db, input.id, input.from, input.count);
    }),

  find: whileOn
    .input(z.object({ id: z.string(), text: z.string().max(200) }))
    .query(async ({ ctx, input }) => {
      if (!(await ownDocument(ctx.db, ctx.user.id, input.id))) throw missing("file");
      return findInside(ctx.db, input.id, input.text);
    }),

  search: whileOn
    .input(z.object({ query: z.string().max(300), mailboxId: z.string().optional() }))
    .query(({ ctx, input }) =>
      ctx.settings.inSearch
        ? searchFiles(ctx.db, ctx.user.id, input.query, { mailboxId: input.mailboxId })
        : [],
    ),

  /** How much has been read, for the settings page. Works while it is off too. */
  stats: userProcedure.query(({ ctx }) => documentStats(ctx.db, ctx.user.id)),
  forgetAll: userProcedure.mutation(async ({ ctx }) => ({
    forgotten: await forget(ctx.db, ctx.user.id),
  })),
});
