import type { Job } from "../jobs";
import { syncOthers, tidyLines } from "./service";

export const servicesJobs: Job[] = [
  {
    name: "Syncing other mail services",
    // A few mailboxes at a time, so one large import blocks nobody.
    run: async (db) => (await Promise.all([1, 2, 3].map(() => syncOthers(db)))).some(Boolean),
    rest: 2000,
  },
  { name: "Closing lines to mail services", run: tidyLines, rest: 30_000 },
];
