import { z } from "zod";

export const screenerSettings = z.object({
  /** Empty means every mailbox of their own. */
  mailboxIds: z.array(z.string()).max(50).nullable().default(null),
  /** Newsletters and offers from someone new wait as well. */
  newsletters: z.boolean().default(true),
  /** Receipts, codes and other mail that a program sends. Holding these back can cost you a login. */
  notices: z.boolean().default(false),
  /** People at the same company, by the part after the @. */
  colleagues: z.boolean().default(true),
  onToday: z.boolean().default(true),
  /** Where mail of someone goes who was turned away. */
  to: z.enum(["trash", "spam", "done"]).default("trash"),
  /** What nobody decided about is marked done after this many days. 0 keeps it waiting. */
  tidyAfter: z.number().int().min(0).max(90).default(30),
});
