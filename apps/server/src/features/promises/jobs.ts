import { chatModel } from "../../ai/model";
import { inBackground, someoneIsWaiting } from "../../ai/priority";
import type { Job } from "../jobs";
import { readNext, remind } from "./work";

export const promisesJobs: Job[] = [
  {
    name: "Reading promises",
    run: async (db) => {
      if (someoneIsWaiting()) return false;
      return inBackground(async (signal) => {
        try {
          return await readNext(db, chatModel(), { signal });
        } catch (error) {
          if (signal.aborted) return false;
          throw error;
        }
      });
    },
    rest: 10_000,
  },
  { name: "Reminding of promises", run: async (db) => void (await remind(db)), rest: 300_000 },
];
