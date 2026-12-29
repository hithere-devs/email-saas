import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db";
import { feature } from "../db/schema";
import { appsSettings } from "./apps/settings";
import { awaySettings } from "./away/settings";
import { calendarSettings } from "./calendar/settings";
import { documentsSettings } from "./documents/settings";
import { followupsSettings } from "./followups/settings";
import { healthSettings } from "./health/settings";
import { peopleSettings } from "./people/settings";
import { phoneSettings } from "./phone/settings";
import { promisesSettings } from "./promises/settings";
import { screenerSettings } from "./screener/settings";
import { servicesSettings } from "./services/settings";
import { teamSettings } from "./team/settings";
import { voiceSettings } from "./voice/settings";

/**
 * Every setting of every feature, with its default. A feature is off until the person turns it on,
 * and nothing of it runs while it is off.
 */
const shapes = {
  followups: followupsSettings,
  documents: documentsSettings,
  calendar: calendarSettings,
  people: peopleSettings,
  health: healthSettings,
  phone: phoneSettings,
  services: servicesSettings,
  team: teamSettings,
  promises: promisesSettings,
  screener: screenerSettings,
  away: awaySettings,
  voice: voiceSettings,
  apps: appsSettings,
};
export type FeatureName = keyof typeof shapes;
export const featureNames = Object.keys(shapes) as [FeatureName, ...FeatureName[]];
export type FeatureSettings<N extends FeatureName> = z.infer<(typeof shapes)[N]>;
export type Feature<N extends FeatureName> = { on: boolean; settings: FeatureSettings<N> };
export type Features = { [N in FeatureName]: Feature<N> };

/** A value that no longer fits, for example after an update, falls back to its default alone. */
export function fillIn<S extends z.ZodObject>(shape: S, saved: Record<string, unknown>) {
  const fields = Object.entries(shape.shape) as [string, z.ZodType][];
  return Object.fromEntries(
    fields.map(([key, field]) => {
      const read = field.safeParse(saved[key]);
      return [key, read.success ? read.data : field.parse(undefined)];
    }),
  ) as z.infer<S>;
}
const complete = <N extends FeatureName>(name: N, saved: Record<string, unknown>) =>
  fillIn(shapes[name], saved) as FeatureSettings<N>;

export async function getFeatures(db: Db, userId: string): Promise<Features> {
  const rows = await db.select().from(feature).where(eq(feature.userId, userId));
  return Object.fromEntries(
    featureNames.map((name) => {
      const row = rows.find((r) => r.name === name);
      return [name, { on: row?.on ?? false, settings: complete(name, row?.settings ?? {}) }];
    }),
  ) as Features;
}

export async function getFeature<N extends FeatureName>(
  db: Db,
  userId: string,
  name: N,
): Promise<Feature<N>> {
  const [row] = await db
    .select()
    .from(feature)
    .where(and(eq(feature.userId, userId), eq(feature.name, name)));
  return { on: row?.on ?? false, settings: complete(name, row?.settings ?? {}) };
}

/** Everyone who has it turned on, with their settings. For work in the background. */
export async function usersWith<N extends FeatureName>(db: Db, name: N) {
  const rows = await db
    .select()
    .from(feature)
    .where(and(eq(feature.name, name), eq(feature.on, true)));
  return rows.map((row) => ({ userId: row.userId, settings: complete(name, row.settings) }));
}

export class SettingProblem extends Error {}

/** Turns a feature on or off, or changes some of its settings. What is left out stays. */
export async function updateFeature<N extends FeatureName>(
  db: Db,
  userId: string,
  name: N,
  change: { on?: boolean; settings?: Partial<FeatureSettings<N>> | Record<string, unknown> },
): Promise<Feature<N>> {
  const fields = shapes[name].shape as Record<string, z.ZodType>;
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(change.settings ?? {})) {
    const read = fields[key]?.safeParse(value);
    if (!read?.success)
      throw new SettingProblem(read?.error.issues[0]?.message ?? `There is no setting ${key}.`);
    patch[key] = read.data;
  }
  return db.transaction(async (tx) => {
    // The row has to exist before it can be locked, so two changes at once do not lose one.
    await tx.insert(feature).values({ userId, name }).onConflictDoNothing();
    const mine = and(eq(feature.userId, userId), eq(feature.name, name));
    const [row] = await tx.select().from(feature).where(mine).for("update");
    const settings = { ...row?.settings, ...patch };
    const checked = shapes[name].safeParse(complete(name, settings));
    if (!checked.success)
      throw new SettingProblem(checked.error.issues[0]?.message ?? "Those settings do not fit.");
    const on = change.on ?? row?.on ?? false;
    await tx.update(feature).set({ on, settings, updatedAt: new Date() }).where(mine);
    return { on, settings: complete(name, settings) };
  });
}
