import type { Db } from "../../db";
import type { Job } from "../jobs";
import { usersWith } from "../settings";
import { type Deps, forgetOld, readNext } from "./documents";

/** Reads files as they arrive, one for each person at a time, and forgets what is too old. */
export async function lookAfterFiles(db: Db, deps: Deps & { now?: Date } = {}) {
  let more = false;
  for (const { userId, settings } of await usersWith(db, "documents")) {
    if (await readNext(db, userId, settings, deps)) more = true;
    await forgetOld(db, userId, settings, deps.now);
  }
  return more;
}

export const documentsJobs: Job[] = [
  { name: "Reading files", run: (db) => lookAfterFiles(db), rest: 10_000 },
];
