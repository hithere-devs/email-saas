import type { mailbox, Person } from "../db/schema";
import { composeRaw } from "../gmail/compose";
import { gmailFor } from "../gmail/connect";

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
  /** Set for replies, so every mail program keeps the conversation together. */
  reply?: { rfcId: string | null; references: string | null; externalThreadId: string | null };
};
/** Where the mail service filed it. Sample mail has no such place. */
export type Receipt = { messageId: string; threadId: string; labels: string[] };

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

export function gmailProvider(client: ReturnType<typeof gmailFor>): MailProvider {
  return {
    async send({ reply, ...mail }) {
      const raw = await composeRaw({
        ...mail,
        inReplyTo: reply?.rfcId,
        references: reply?.references,
      });
      const sent = await client.send(raw, reply?.externalThreadId);
      return { messageId: sent.id, threadId: sent.threadId, labels: sent.labelIds ?? ["SENT"] };
    },
  };
}

export function providerFor(box: typeof mailbox.$inferSelect): MailProvider {
  if (box.provider === "sample") return sample;
  if (box.provider === "gmail") return gmailProvider(gmailFor(box));
  throw new Error(`This version cannot send through ${box.provider} yet.`);
}
