import { chatModel } from "../../ai/model";
import { someoneIsWaiting } from "../../ai/priority";
import type { Job } from "../jobs";
import { catchUp, followUpNext, forgetOld } from "./work";

export const followupsJobs: Job[] = [
  // Quick and without a model, so an answer ends a plan within seconds.
  { name: "Watching for answers", run: async (db) => void (await catchUp(db)), rest: 5000 },
  {
    name: "Following up",
    run: async (db) => (someoneIsWaiting() ? false : followUpNext(db, { model: chatModel() })),
    rest: 10_000,
  },
  {
    name: "Clearing old follow-ups",
    run: async (db) => void (await forgetOld(db)),
    rest: 86_400_000,
  },
];
