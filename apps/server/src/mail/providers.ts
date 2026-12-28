import type { Person } from "../db/schema";

export type OutgoingMail = {
  from: Person;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  text: string;
};

/** What a mail service must do. Gmail and Outlook will each add one of these. */
export interface MailProvider {
  send(mail: OutgoingMail): Promise<void>;
}

/** Delivers nothing. Addresses at bounce.example fail, so the failure path can be tried. */
const sample: MailProvider = {
  async send(mail) {
    const everyone = [...mail.to, ...mail.cc, ...mail.bcc];
    const refused = everyone.find((p) => p.address.endsWith("@bounce.example"));
    if (refused) throw new Error(`${refused.address} does not accept mail.`);
  },
};

export function providerFor(kind: string): MailProvider {
  if (kind === "sample") return sample;
  throw new Error(`This version cannot send through ${kind} yet.`);
}
