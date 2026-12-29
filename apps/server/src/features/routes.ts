import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { type router, userProcedure } from "../api/trpc";
import { appsRoutes } from "./apps/routes";
import { awayRoutes } from "./away/routes";
import { calendarRoutes } from "./calendar/routes";
import { documentsRoutes } from "./documents/routes";
import { followupsRoutes } from "./followups/routes";
import { healthRoutes } from "./health/routes";
import { peopleRoutes } from "./people/routes";
import { phoneRoutes } from "./phone/routes";
import { promisesRoutes } from "./promises/routes";
import { screenerRoutes } from "./screener/routes";
import { servicesRoutes } from "./services/routes";
import { featureNames, getFeatures, SettingProblem, updateFeature } from "./settings";
import { teamRoutes } from "./team/routes";

export const featureRoutes = {
  features: userProcedure.query(({ ctx }) => getFeatures(ctx.db, ctx.user.id)),

  updateFeature: userProcedure
    .input(
      z.object({
        name: z.enum(featureNames),
        on: z.boolean().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .mutation(async ({ ctx, input: { name, ...change } }) => {
      try {
        await updateFeature(ctx.db, ctx.user.id, name, change);
        return { name };
      } catch (error) {
        if (error instanceof SettingProblem)
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
    }),

  followups: followupsRoutes,
  documents: documentsRoutes,
  calendar: calendarRoutes,
  people: peopleRoutes,
  health: healthRoutes,
  phone: phoneRoutes,
  services: servicesRoutes,
  team: teamRoutes,
  promises: promisesRoutes,
  screener: screenerRoutes,
  away: awayRoutes,
  apps: appsRoutes,
} satisfies Parameters<typeof router>[0];
