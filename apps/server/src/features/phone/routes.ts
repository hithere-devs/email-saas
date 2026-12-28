import { and, count, eq } from "drizzle-orm";
import { z } from "zod";
import { bad, missing, router, userProcedure } from "../../api/trpc";
import { pushDevice } from "../../db/schema";
import { isPushService, serverKeys } from "./push";
import { deliver } from "./tell";

const byId = z.object({ id: z.string() });

export const phoneRoutes = router({
  /** Which devices get notifications, and the key a new one needs. */
  devices: userProcedure.query(async ({ ctx }) => ({
    publicKey: (await serverKeys(ctx.db)).publicKey,
    devices: await ctx.db
      .select({
        id: pushDevice.id,
        name: pushDevice.name,
        createdAt: pushDevice.createdAt,
        reachedAt: pushDevice.reachedAt,
      })
      .from(pushDevice)
      .where(eq(pushDevice.userId, ctx.user.id))
      .orderBy(pushDevice.createdAt),
  })),

  addDevice: userProcedure
    .input(
      z.object({
        endpoint: z.url().max(2000),
        p256dh: z.string().min(20).max(200),
        auth: z.string().min(8).max(100),
        name: z.string().trim().min(1).max(60),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!isPushService(input.endpoint)) throw bad("This browser is not supported yet.");
      const [had] = await ctx.db
        .select({ n: count() })
        .from(pushDevice)
        .where(eq(pushDevice.userId, ctx.user.id));
      if ((had?.n ?? 0) >= 20) throw bad("20 devices are connected. Remove one first.");
      const values = { ...input, userId: ctx.user.id };
      const [saved] = await ctx.db
        .insert(pushDevice)
        .values(values)
        // The same browser, perhaps with someone else signed in now.
        .onConflictDoUpdate({ target: pushDevice.endpoint, set: values })
        .returning({ id: pushDevice.id });
      if (!saved) throw missing("device");
      return saved;
    }),

  removeDevice: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const [gone] = await ctx.db
      .delete(pushDevice)
      .where(and(eq(pushDevice.id, input.id), eq(pushDevice.userId, ctx.user.id)))
      .returning({ id: pushDevice.id });
    if (!gone) throw missing("device");
    return gone;
  }),

  /** Sends one at once, also in quiet hours, so the person knows it works. */
  test: userProcedure.input(byId).mutation(async ({ ctx, input }) => {
    const reached = await deliver(
      ctx.db,
      ctx.user.id,
      {
        title: "Notifications work",
        body: "This is how mail that needs you will look.",
        url: "/mail/today",
        tag: "test",
      },
      { only: input.id },
    );
    if (!reached) throw bad("It did not arrive. Turn notifications off and on again here.");
    return { reached };
  }),
});
