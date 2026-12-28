import { z } from "zod";

export const servicesSettings = z.object({
  /** Which services can be added. Mailboxes that are here already stay. */
  outlook: z.boolean().default(true),
  imap: z.boolean().default(true),
  /** Seconds between two looks for new mail. */
  every: z
    .union([z.literal(15), z.literal(30), z.literal(60), z.literal(300), z.literal(900)])
    .default(30),
  /** Keeps a line open to IMAP services that can say at once when something arrives. */
  live: z.boolean().default(true),
  /** How far back to look when a mailbox is added. */
  importDays: z.number().int().min(1).max(3650).default(90),
  /** Larger messages come in with their text only. */
  maxMessageMb: z.number().int().min(1).max(100).default(25),
  /** Puts replies without references with the conversation they seem to belong to. */
  bySubject: z.boolean().default(true),
  /** Says so on the phone when a service no longer lets the app in. */
  tellLost: z.boolean().default(true),

  /* What a newly added mailbox starts with. Each one can be changed on its own later. */
  folders: z.enum(["all", "main"]).default("all"),
  archiveOnDone: z.boolean().default(false),
  leaveTrash: z.boolean().default(false),
  sentCopy: z.enum(["auto", "always", "never"]).default("auto"),
});
