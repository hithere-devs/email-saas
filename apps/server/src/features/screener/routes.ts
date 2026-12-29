import { z } from "zod";
import { bad, missing, userProcedure } from "../../api/trpc";
import {
  decideSender,
  forgetChoice,
  listChoices,
  listNewSenders,
  NotTheirs,
} from "../../mail/senders";

const who = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .regex(/^[^\s@]*@[^\s@]+\.[^\s@]+$/, "Write an address, or a whole place like @example.com.");

/** Who gets in. Blocking works for everyone, also with the feature itself off. */
export const screenerRoutes = {
  waiting: userProcedure
    .input(z.object({ mailboxId: z.string().optional() }).optional())
    .query(({ ctx, input }) => listNewSenders(ctx.db, ctx.user.id, input?.mailboxId)),

  decide: userProcedure
    .input(
      z.object({
        who: z.array(who).min(1).max(100),
        name: z.string().max(200).optional(),
        mailboxId: z.string().nullish(),
        allow: z.boolean(),
        lane: z.enum(["read", "rest"]).optional(),
        to: z.enum(["trash", "spam", "done"]).optional(),
        old: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input: { allow, lane, to, old, ...rest } }) => {
      try {
        return await decideSender(
          ctx.db,
          ctx.user.id,
          allow ? { ...rest, allow, lane } : { ...rest, allow, to, old },
        );
      } catch (error) {
        if (error instanceof NotTheirs)
          throw bad("Only someone who manages this mailbox can decide who gets in.");
        throw error;
      }
    }),

  choices: userProcedure.query(({ ctx }) => listChoices(ctx.db, ctx.user.id)),
  forget: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const gone = await forgetChoice(ctx.db, ctx.user.id, input.id);
    if (!gone) throw missing("choice");
    return gone;
  }),
};
