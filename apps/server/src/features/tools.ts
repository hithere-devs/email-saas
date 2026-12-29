import type { Toolbox } from "../agent/tool";
import type { Db } from "../db";
import { calendarTools } from "./calendar/tools";
import { documentsTools } from "./documents/tools";
import { followupsTools } from "./followups/tools";
import { healthTools } from "./health/tools";
import { peopleTools } from "./people/tools";
import { phoneTools } from "./phone/tools";
import { promisesTools } from "./promises/tools";
import { screenerTools } from "./screener/tools";
import { servicesTools } from "./services/tools";
import { type FeatureName, getFeatures } from "./settings";
import { teamTools } from "./team/tools";

const tools: Record<FeatureName, Toolbox> = {
  followups: followupsTools,
  documents: documentsTools,
  calendar: calendarTools,
  people: peopleTools,
  health: healthTools,
  phone: phoneTools,
  services: servicesTools,
  team: teamTools,
  promises: promisesTools,
  screener: screenerTools,
  // Nothing in these for the agent to do.
  away: {},
  voice: {},
  apps: {},
};

/** The tools of every feature that is on, by its name. */
export async function featureTools(db: Db, userId: string): Promise<Record<string, Toolbox>> {
  const features = await getFeatures(db, userId);
  return Object.fromEntries(
    Object.entries(tools).filter(([name]) => features[name as FeatureName].on),
  );
}
