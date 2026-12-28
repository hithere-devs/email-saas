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
  // Gmail reads the Bcc line to know who gets a copy, then removes it.
  composed.keepBcc = true;
  return composed.build();
}
