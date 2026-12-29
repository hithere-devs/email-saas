import { z } from "zod";

export const appsSettings = z.object({
  /** read: only look. draft: also write drafts. file: also mark done, star, label and snooze. */
  may: z.enum(["read", "draft", "file"]).default("draft"),
  mailboxIds: z.array(z.string()).max(50).nullable().default(null),
});
