import { getDb } from "../db";
import type { CalendarPart, mailbox, Person } from "../db/schema";
import { otherService } from "../features/services/service";
import { gmailFor } from "../gmail/connect";
import { gmailService } from "../gmail/sync";
import type { Report } from "./bounce";
import type { MailService } from "./service";

export type OutgoingMail = {
  from: Person;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  text: string;
  files?: { name: string; mimeType: string; data: Buffer }[];
  /** Further lines for the head of the mail, such as how to unsubscribe. */
  headers?: Record<string, string>;
  /** For mail that calendar programs act on. */
  calendar?: CalendarPart | null;
  /** Set for replies, so every mail program keeps the conversation together. */
  reply?: {
    rfcId: string | null;
    references: string | null;
    externalThreadId: string | null;
    /** The message that is answered, by its ID at the mail service. */
    externalId?: string | null;
  };
};
/** Where the mail service filed it. Sample mail has no such place. */
export type Receipt = {
  messageId: string;
  threadId: string;
  labels: string[];
  /** The Message-ID header, when it is known at once. */
  rfcId?: string | null;
  /** People the mail service refused while it took the mail for the others. */
  refused?: Report[];
};

/** What a mail service must do. */
export interface MailProvider {
  // biome-ignore lint/suspicious/noConfusingVoidType: sample mail has nothing to report
  send(mail: OutgoingMail): Promise<Receipt | void>;
}

/** Delivers nothing. Addresses at bounce.example fail, so the failure path can be tried. */
const sample: MailProvider = {
  async send(mail) {
    const everyone = [...mail.to, ...mail.cc, ...mail.bcc];
    const refused = everyone.find((p) => p.address.endsWith("@bounce.example"));
    if (refused) throw new Error(`${refused.address} does not accept mail.`);
  },
};

/** The mail service of a mailbox. Sample mail has none. */
export async function serviceFor(box: typeof mailbox.$inferSelect): Promise<MailService | null> {
  if (box.provider === "sample") return null;
  return box.provider === "gmail" ? gmailService(gmailFor(box)) : otherService(getDb(), box);
}

export function providerFor(box: typeof mailbox.$inferSelect): MailProvider {
  if (box.provider === "sample") return sample;
  return { send: async (mail) => (await serviceFor(box))?.send(mail) };
}
