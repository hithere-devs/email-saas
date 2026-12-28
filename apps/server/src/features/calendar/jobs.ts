import type { Job } from "../jobs";
import { usersWith } from "../settings";
import { forgetOldOffers, holdOffers, releaseOffers } from "./free";
import { fetchCalendarFiles, readInvitations } from "./invites";
import { remind } from "./remind";
import { syncNextSource } from "./sources";

export const calendarJobs: Job[] = [
  { name: "Syncing calendars", run: (db) => syncNextSource(db), rest: 5000 },
  { name: "Reading invitations", run: (db) => readInvitations(db), rest: 3000 },
  { name: "Fetching calendar files", run: (db) => fetchCalendarFiles(db), rest: 60_000 },
  { name: "Calendar reminders", run: (db) => remind(db), rest: 20_000 },
  {
    name: "Keeping offered times free",
    run: async (db) => {
      await holdOffers(db);
      for (const { userId } of await usersWith(db, "calendar")) await releaseOffers(db, userId);
      await forgetOldOffers(db);
    },
    rest: 30_000,
  },
];
