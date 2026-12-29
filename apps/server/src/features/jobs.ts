import type { Db } from "../db";
import { awayJobs } from "./away/jobs";
import { calendarJobs } from "./calendar/jobs";
import { documentsJobs } from "./documents/jobs";
import { followupsJobs } from "./followups/jobs";
import { healthJobs } from "./health/jobs";
import { peopleJobs } from "./people/jobs";
import { phoneJobs } from "./phone/jobs";
import { promisesJobs } from "./promises/jobs";
import { screenerJobs } from "./screener/jobs";
import { servicesJobs } from "./services/jobs";
import { teamJobs } from "./team/jobs";

/**
 * Work of a feature that goes on by itself. It looks after everyone who has the feature on, does a
 * little at a time, and returns true when there is more to do at once.
 */
export type Job = {
  /** For the log: "Checking follow-ups". */
  name: string;
  run: (db: Db) => Promise<unknown>;
  /** Milliseconds between rounds. */
  rest: number;
};

export const featureJobs = (): Job[] => [
  ...followupsJobs,
  ...documentsJobs,
  ...calendarJobs,
  ...peopleJobs,
  ...healthJobs,
  ...phoneJobs,
  ...servicesJobs,
  ...teamJobs,
  ...promisesJobs,
  ...screenerJobs,
  ...awayJobs,
];
