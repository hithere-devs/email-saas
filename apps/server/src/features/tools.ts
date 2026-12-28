import type { Toolbox } from "../agent/tool";
import type { Db } from "../db";
import { calendarTools } from "./calendar/tools";
import { documentsTools } from "./documents/tools";
import { followupsTools } from "./followups/tools";
import { healthTools } from "./health/tools";
import { peopleTools } from "./people/tools";
import { phoneTools } from "./phone/tools";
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
};

/** The tools of every feature that is on. */
export async function featureTools(db: Db, userId: string): Promise<Toolbox> {
  const features = await getFeatures(db, userId);
  return Object.assign(
    {},
    ...Object.entries(tools).map(([name, set]) => (features[name as FeatureName].on ? set : {})),
  );
}
