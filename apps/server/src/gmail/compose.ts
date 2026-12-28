import MailComposer from "nodemailer/lib/mail-composer";
import type { Person } from "../db/schema";

export type RawMail = {
  from: Person;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  text: string;
  inReplyTo?: string | null;
  references?: string | null;
  files?: { name: string; mimeType: string; data: Buffer }[];
  headers?: Record<string, string>;
  /** Chosen here when the mail service does not say afterwards which one it gave. */
  messageId?: string;
  date?: Date;
  /** Gmail reads the Bcc line to know who gets a copy, then removes it. SMTP servers do not. */
  keepBcc?: boolean;
};

/** Writes a standard email as bytes. The library escapes names and subjects, so they cannot add headers. */
export async function composeRaw(mail: RawMail) {
  const composed = new MailComposer({
    from: mail.from,
    to: mail.to,
    cc: mail.cc,
    bcc: mail.bcc,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    headers: mail.headers,
    messageId: mail.messageId,
    date: mail.date,
    attachments: mail.files?.map((f) => ({
      filename: f.name,
      contentType: f.mimeType,
      content: f.data,
    })),
    ...(mail.inReplyTo && {
      inReplyTo: mail.inReplyTo,
      references: [mail.references, mail.inReplyTo].filter(Boolean).join(" "),
    }),
  }).compile();
  composed.keepBcc = mail.keepBcc ?? true;
  return composed.build();
}
