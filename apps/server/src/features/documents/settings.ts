import { z } from "zod";

const on = (value: boolean) => z.boolean().default(value);

export const documentsSettings = z.object({
  /* Which files. */
  pdf: on(true),
  excel: on(true),
  word: on(true),
  slides: on(true),
  csv: on(true),
  text: on(true),
  web: on(true),
  mail: on(true),
  maxMb: z.number().int().min(1).max(20).default(10),
  maxPages: z.number().int().min(10).max(1000).default(200),
  maxRows: z.number().int().min(100).max(50_000).default(10_000),

  /* When. */
  when: z.enum(["asked", "arrival"]).default("asked"),
  /** Only these mailboxes. Null means all of them, also ones that are added later. */
  mailboxIds: z.array(z.string()).nullable().default(null),
  /** How far back files in older mail are read by themselves, in days. */
  backDays: z.number().int().min(1).max(365).default(7),
  /** Also files from programs: invoices, tickets, statements. */
  automatic: on(false),
  /** Also files in mail the person sent. */
  sent: on(false),
  perDay: z.number().int().min(1).max(1000).default(100),

  /* What for. */
  inSearch: on(true),
  inAnswers: on(true),
  /** How much of a file goes along when AI reads or answers a conversation. */
  extract: z.enum(["short", "long"]).default("short"),
  forAgent: on(true),

  /** How long the words are kept, in days. 0 means until the mail is gone. */
  keepDays: z.number().int().min(0).max(3650).default(0),
});
