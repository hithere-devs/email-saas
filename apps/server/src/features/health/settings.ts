import { z } from "zod";

const perDay = z.number().int().min(1).max(2000);
/** 0 keeps the same number every day. */
const growth = z.number().int().min(0).max(2000);
export const buildUp = z.object({
  startPerDay: perDay,
  growPerDay: growth,
  topPerDay: perDay,
});

export const healthSettings = z.object({
  recheckHours: z.number().int().min(1).max(720).default(24),
  tellWhenBroken: z.boolean().default(true),
  /** Asks public lists of senders of spam. Their answer is not always available. */
  blocklists: z.boolean().default(false),

  buildUp: z.boolean().default(true),
  startPerDay: perDay.default(20),
  growPerDay: growth.default(10),
  topPerDay: perDay.default(100),
  /** Other numbers for single mailboxes, by ID. */
  perMailbox: z.record(z.string(), buildUp).default({}),
  gapSeconds: z.number().int().min(0).max(3600).default(60),
  /** By how many percent the time between two emails differs. */
  gapVariation: z.number().int().min(0).max(90).default(50),
  /** To one receiving domain a day. 0 means no limit. */
  perDomain: z.number().int().min(0).max(1000).default(20),
  onFailures: z.enum(["pause", "warn", "off"]).default("pause"),
  failPercent: z.number().int().min(1).max(50).default(8),
  failWindow: z.number().int().min(10).max(500).default(50),
  /** The same limits for mail the person writes and sends. */
  limitByHand: z.boolean().default(false),

  fillFailed: z.boolean().default(true),
  fillOptOuts: z.boolean().default(true),
  warnByHand: z.boolean().default(true),

  optOut: z.boolean().default(false),
  /** many: what the agent sends to several people. automatic: also single mail it sends, and follow-ups. */
  optOutFor: z.enum(["many", "automatic"]).default("many"),
  optOutText: z.string().trim().max(300).default("If you would rather not hear from me,"),
  optOutLink: z.string().trim().min(1, "The link needs words.").max(80).default("let me know here"),

  checkDrafts: z.boolean().default(true),
  maxLinks: z.number().int().min(1).max(50).default(5),
});
