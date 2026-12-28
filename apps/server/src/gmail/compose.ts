import MailComposer from "nodemailer/lib/mail-composer";
import type { CalendarPart, Person } from "../db/schema";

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
  calendar?: CalendarPart | null;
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
    // Every calendar program looks for this part, next to the text of the mail.
    ...(mail.calendar && {
      icalEvent: {
        method: mail.calendar.method,
        content: mail.calendar.ics,
        filename: mail.calendar.method === "REQUEST" ? "invite.ics" : "answer.ics",
      },
    }),
    ...(mail.inReplyTo && {
      inReplyTo: mail.inReplyTo,
      references: [mail.references, mail.inReplyTo].filter(Boolean).join(" "),
    }),
  }).compile();
  composed.keepBcc = mail.keepBcc ?? true;
  return composed.build();
}
