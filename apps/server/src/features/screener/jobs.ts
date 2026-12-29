import { tidyHeld } from "../../mail/senders";
import type { Job } from "../jobs";
import { usersWith } from "../settings";

export const screenerJobs: Job[] = [
  {
    name: "Filing mail from new senders",
    run: async (db) => {
      for (const { userId, settings } of await usersWith(db, "screener"))
        await tidyHeld(db, userId, settings.tidyAfter);
    },
    rest: 3_600_000,
  },
];
