import { z } from "zod";

/** A line that says who gets which mail. The first one that fits counts. */
export const handRule = z.object({
  kind: z.enum(["from", "to", "words"]),
  /** An address, the part after the @, or words that are all in the mail. */
  value: z.string().trim().min(1).max(200),
  /** Who gets it. */
  userId: z.string(),
});
export type HandRule = z.infer<typeof handRule>;

/** What holds for everyone who works in one shared mailbox. */
export const shareSettings = z.object({
  /** Read and starred: apart for each person, or one for all. */
  reads: z.enum(["person", "shared"]).default("person"),
  /** The name on answers: the mailbox's, the writer's, or both, like "Ana (Support)". */
  names: z.enum(["mailbox", "person", "both"]).default("mailbox"),
  signatures: z.enum(["mailbox", "person"]).default("mailbox"),
  /** People who only "can answer" need a yes from someone else before their mail leaves. */
  approval: z.boolean().default(false),
  approvers: z.enum(["managers", "anyone"]).default("managers"),

  /** Says so before a second answer goes out. */
  warn: z.boolean().default(true),
  /** For how many minutes an answer counts as just sent. */
  warnMinutes: z.number().int().min(1).max(120).default(10),
  /** Answering a conversation nobody has makes it yours. */
  takeOnAnswer: z.boolean().default(true),
  /** Where a conversation goes after an answer. "sort" leaves it to the usual sorting. */
  afterAnswer: z.enum(["sort", "waiting", "closed"]).default("sort"),
  /** People who can only read may write notes as well. */
  readersNote: z.boolean().default(true),

  /** Who gets new mail that no line below names. */
  hand: z.enum(["off", "turn", "least"]).default("off"),
  /** Only mail that wants an answer, or everything a person wrote. */
  handWhat: z.enum(["reply", "all"]).default("reply"),
  rules: z.array(handRule).max(50).default([]),
  /** When nobody is at work: wait for someone, or give it to someone anyway. */
  outside: z.enum(["wait", "anyway"]).default("wait"),
  /** New mail in a conversation of someone who is away goes to someone else. */
  cover: z.boolean().default(true),

  /** Reminds people of mail that has waited too long. */
  remind: z.boolean().default(true),
  lateHours: z.number().int().min(1).max(240).default(24),
  /** That much later everyone hears about it. 0 means never. */
  everyoneHours: z.number().int().min(0).max(240).default(24),
  /** Saturdays and Sundays count as waiting. */
  countWeekends: z.boolean().default(false),
});
export type ShareSettings = z.infer<typeof shareSettings>;
