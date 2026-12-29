import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { missing, userProcedure } from "../../api/trpc";
import { promise, thread } from "../../db/schema";
import { listPromises, theirs } from "./list";

export const promisesRoutes = {
  list: userProcedure
    .input(z.object({ mailboxId: z.string().optional() }).optional())
    .query(({ ctx, input }) => listPromises(ctx.db, ctx.user.id, input?.mailboxId)),

  /** Kept, dropped, open again, or with another date. */
  change: userProcedure
    .input(
      z
        .object({
          state: z.enum(["open", "kept", "dropped"]),
          dueAt: z.date().nullable(),
          what: z.string().trim().min(1).max(120),
        })
        .partial()
        .extend({ id: z.string() }),
    )
    .mutation(async ({ ctx, input: { id, ...patch } }) => {
      const mine = ctx.db.select({ id: thread.id }).from(thread).where(theirs(ctx.db, ctx.user.id));
      const [saved] = await ctx.db
        .update(promise)
        .set({
          ...patch,
          ...(patch.state && { closedBy: patch.state === "open" ? null : ("person" as const) }),
          ...(patch.dueAt !== undefined && { remindedAt: null }),
        })
        .where(and(eq(promise.id, id), inArray(promise.threadId, mine)))
        .returning({ id: promise.id });
      if (!saved) throw missing("promise");
      return saved;
    }),
};
