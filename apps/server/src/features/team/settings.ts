import { z } from "zod";

export const teamTabs = ["mine", "nobody", "all", "late", "mentions", "approvals"] as const;

/**
 * What each person chooses for themselves. What holds for everyone in a mailbox is kept with the
 * mailbox, see share.ts.
 */
export const teamSettings = z.object({
  /** What the team page shows first. */
  firstTab: z.enum(teamTabs).default("mine"),
  /** Which shared mail Today asks about: yours, also what nobody has, or everything. */
  today: z.enum(["mine", "open", "all"]).default("open"),
  /** A small initial in lists, for who has a conversation. */
  showHolder: z.boolean().default(true),
  /** Lets the others see that you are reading. That you are answering is always shown. */
  showReading: z.boolean().default(true),
  /** News on the phone. */
  tellGiven: z.boolean().default(true),
  tellMentions: z.boolean().default(true),
  tellMine: z.boolean().default(true),
  tellNobody: z.boolean().default(false),
  tellLate: z.boolean().default(true),
  tellApprovals: z.boolean().default(true),
  /** How long a new invitation works, in days. */
  inviteDays: z.number().int().min(1).max(30).default(7),
});
