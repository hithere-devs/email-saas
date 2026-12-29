import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { missing, userProcedure } from "../../api/trpc";
import {
  appUse,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "../../db/schema";
import { appsAddress, appsPossible } from "./address";

export const appsRoutes = {
  /** The address to give an app, and the apps that may use this mail. */
  overview: userProcedure.query(async ({ ctx }) => {
    const { db, user } = ctx;
    const rows = await db
      .select({
        clientId: oauthConsent.clientId,
        scopes: oauthConsent.scopes,
        since: oauthConsent.createdAt,
        name: oauthClient.name,
        uri: oauthClient.uri,
        redirects: oauthClient.redirectUris,
      })
      .from(oauthConsent)
      .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
      .where(eq(oauthConsent.userId, user.id))
      .orderBy(desc(oauthConsent.createdAt));
    const uses = await db
      .select({
        id: appUse.id,
        clientId: appUse.clientId,
        what: appUse.what,
        at: appUse.createdAt,
      })
      .from(appUse)
      .where(eq(appUse.userId, user.id))
      .orderBy(desc(appUse.createdAt))
      .limit(40);
    return {
      possible: appsPossible(),
      address: appsAddress(),
      apps: rows.map(({ redirects, ...row }) => ({
        ...row,
        host: redirects[0] && URL.canParse(redirects[0]) ? new URL(redirects[0]).host : null,
      })),
      uses,
    };
  }),

  /** Who asks, for the page where someone says yes or no. */
  asking: userProcedure.input(z.object({ clientId: z.string() })).query(async ({ ctx, input }) => {
    const [found] = await ctx.db
      .select({ name: oauthClient.name, uri: oauthClient.uri })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, input.clientId));
    const from = URL.canParse(input.clientId) ? new URL(input.clientId).host : null;
    return { name: found?.name ?? null, uri: found?.uri ?? null, host: from };
  }),

  /** Ends the access of one app at once. */
  disconnect: userProcedure
    .input(z.object({ clientId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { db, user } = ctx;
      const gone = await db.transaction(async (tx) => {
        for (const table of [oauthAccessToken, oauthRefreshToken] as const)
          await tx
            .delete(table)
            .where(and(eq(table.clientId, input.clientId), eq(table.userId, user.id)));
        return tx
          .delete(oauthConsent)
          .where(and(eq(oauthConsent.clientId, input.clientId), eq(oauthConsent.userId, user.id)))
          .returning({ id: oauthConsent.id });
      });
      if (!gone.length) throw missing("app");
      await db
        .delete(appUse)
        .where(and(eq(appUse.userId, user.id), inArray(appUse.clientId, [input.clientId])));
      return { clientId: input.clientId };
    }),
};
