import { z } from "zod";

export const promisesSettings = z.object({
  /** What the person said they would do, and what others said to them. */
  mine: z.boolean().default(true),
  theirs: z.boolean().default(true),
  onToday: z.boolean().default(true),
  /** Days before the date that it comes up. 0 is the day itself. */
  before: z.number().int().min(0).max(7).default(1),
  /** Also on the phone, when that is set up. */
  tell: z.boolean().default(true),
  /** Takes one off the list when a later email says it is done. */
  close: z.boolean().default(true),
  mailboxIds: z.array(z.string()).max(50).nullable().default(null),
});
