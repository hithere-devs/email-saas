import type { Job } from "../jobs";
import { answerNext, endAway } from "./work";

export const awayJobs: Job[] = [
  { name: "Saying that someone is away", run: (db) => answerNext(db), rest: 5000 },
  { name: "Ending time away", run: async (db) => void (await endAway(db)), rest: 600_000 },
];
