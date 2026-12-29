import { and, desc, eq, gt } from "drizzle-orm";
import { userProcedure } from "../../api/trpc";
import { awayTold, mailbox } from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import { getFeature } from "../settings";
import { isAway } from "./work";

export const awayRoutes = {
  /** Whether people hear it now, and who did in the last weeks. */
  status: userProcedure.query(async ({ ctx }) => {
    const { on, settings } = await getFeature(ctx.db, ctx.user.id, "away");
    const { timeZone } = await getPreferences(ctx.db, ctx.user.id);
    const told = await ctx.db
      .select({ address: awayTold.address, at: awayTold.at, mailboxId: awayTold.mailboxId })
      .from(awayTold)
      .innerJoin(mailbox, eq(mailbox.id, awayTold.mailboxId))
      .where(
        and(
          eq(mailbox.userId, ctx.user.id),
          gt(awayTold.at, new Date(Date.now() - 30 * 86_400_000)),
        ),
      )
      .orderBy(desc(awayTold.at))
      .limit(100);
    return { state: on ? isAway(settings, timeZone) : ("off" as const), told };
  }),
};
