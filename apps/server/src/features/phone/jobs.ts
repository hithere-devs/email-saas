import type { Job } from "../jobs";
import { watch } from "./watch";

export const phoneJobs: Job[] = [{ name: "Notifying phones", run: (db) => watch(db), rest: 5000 }];
