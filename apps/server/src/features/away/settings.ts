import { z } from "zod";

/** On the person's own clock. */
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a day.")
  .nullable()
  .default(null);

export const awaySettings = z.object({
  /** The first and the last day. It needs one of them: without a last day it goes on until turned off. */
  from: day,
  until: day,
  text: z
    .string()
    .trim()
    .max(5000)
    .default("Hi,\n\nI'm away and will answer when I'm back.\n\nBest"),
  /** Only people they have written to before. */
  onlyKnown: z.boolean().default(false),
  /** The same person hears it again after this many days. */
  every: z.number().int().min(1).max(30).default(4),
  mailboxIds: z.array(z.string()).max(50).nullable().default(null),
});
