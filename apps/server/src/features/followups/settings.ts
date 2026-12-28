import { z } from "zod";

const hour = z.number().int().min(0).max(24);
/** An address, or a whole domain with or without the @ in front. */
export const addressOrDomain = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .regex(
    /^([^\s@,;]+)?@?[^\s@,;]+\.[^\s@,;.]+$/,
    "Write an address, or a domain like example.com.",
  );

export const followupsSettings = z.object({
  /** What happens when a follow-up is due. Can be changed for a single email. */
  mode: z.enum(["ask", "draft", "send"]).default("ask"),
  /** Empty means the first one in the list. */
  defaultPlanId: z.string().nullable().default(null),
  tellWhenDue: z.boolean().default(true),

  startFor: z.enum(["never", "agent", "new", "all"]).default("never"),
  /** Only for "all": mail that asks for something. */
  onlyQuestions: z.boolean().default(true),
  /** Empty means every mailbox. */
  startMailboxes: z.array(z.string()).max(50).nullable().default(null),
  leaveOut: z.array(addressOrDomain).max(500).default([]),

  autoReply: z.enum(["pause", "answer", "ignore"]).default("pause"),
  pauseDays: z.number().int().min(1).max(30).default(7),
  stopOnClick: z.boolean().default(false),
  stopWhenDone: z.boolean().default(true),
  /** They wrote, but in another conversation. */
  stopOnOtherMail: z.boolean().default(true),

  fromHour: hour.max(23).default(9),
  toHour: hour.min(1).default(17),
  /** 1 is Monday, 7 is Sunday. */
  weekdays: z
    .array(z.number().int().min(1).max(7))
    .min(1, "Choose at least one day.")
    .max(7)
    .default([1, 2, 3, 4, 5]),
  /** Only what goes out by itself. */
  perDay: z.number().int().min(1).max(500).default(30),

  /** How long an answer to the last one is waited for. */
  waitAfterLast: z.number().int().min(1).max(30).default(7),
  afterLast: z.enum(["leave", "done", "tell"]).default("leave"),
});
