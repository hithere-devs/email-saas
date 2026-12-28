import type { Job } from "../jobs";
import { watchHealth } from "./watch";

export const healthJobs: Job[] = [
  { name: "Watching sender health", run: async (db) => void (await watchHealth(db)), rest: 60_000 },
];
