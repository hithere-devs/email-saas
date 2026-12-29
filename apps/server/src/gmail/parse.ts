import { addressParser, decodeWords } from "postal-mime";
import type { Person, Unsubscribe } from "../db/schema";
import { type Report, readReport } from "../mail/bounce";
import { htmlToText, textToHtml, tidyText, withoutQuotes } from "../mail/html";
import { withoutPixels } from "../mail/tracking";
import type { GmailMessage, GmailPart } from "./client";

export type ParsedFile = {
  name: string;
  mimeType: string;
  size: number;
  /** Null for files that are listed, but cannot be fetched. */
  partId: string | null;
  contentId: string | null;
};
export type ParsedMessage = {
  externalId: string;
  externalThreadId: string;
  labels: string[];
  subject: string;
  from: Person;
  to: Person[];
  cc: Person[];
  sentAt: Date;
  html: string;
  text: string;
  unsubscribeUrl: string | null;
  /** How its sender can be told to stop, besides opening that page. */
  unsubscribe: Unsubscribe;
  /** An answer that says someone is away. */
  away: boolean;
  /** The headers say a program sent this, not a person. */
  automated: boolean;
  rfcId: string | null;
  references: string | null;
  files: ParsedFile[];
  /** An invitation, or an answer to one, for the calendar. */
  calendar?: string | null;
  /** Set when a mail server reports that something did not arrive. */
  report: Report[];
};

/** Postgres cannot store this character, and some mail contains it. */
const clean = (text: string) => text.replaceAll("\u0000", "");

const header = (part: GmailPart | undefined, name: string) =>
  part?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";

function people(value: string): Person[] {
  if (!value) return [];
  return addressParser(value)
    .flatMap((entry) => entry.group ?? [entry])
    .flatMap(({ name, address }) =>
      address
        ? [{ name: clean(decodeWords(name ?? "")).trim(), address: clean(address).trim() }]
        : [],
    );
}

function decodeBody(part: GmailPart) {
  const bytes = Buffer.from(part.body?.data ?? "", "base64url");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    const charset = header(part, "content-type").match(/charset="?([\w.:-]+)/i)?.[1];
    try {
      return new TextDecoder(charset ?? "windows-1252").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}

/** Only a normal web page. Some senders give an address to write to instead. */
function unsubscribePage(value: string) {
  const url = value.match(/<(https:\/\/[^>\s]+)>/i)?.[1];
  return url && url.length < 2000 ? url : null;
}

/** With this header one request is enough, and nobody has to click through a page. RFC 8058. */
const unsubscribeWays = (top: GmailPart | undefined): Unsubscribe => {
  const list = header(top, "list-unsubscribe");
  return {
    oneClick:
      Boolean(unsubscribePage(list)) &&
      /list-unsubscribe\s*=\s*one-click/i.test(header(top, "list-unsubscribe-post")),
    mail: list.match(/<(mailto:[^>\s]+)>/i)?.[1]?.slice(0, 1000) ?? null,
  };
};

/** Senders of automated mail say so, mostly to keep out-of-office replies away. */
const sentByProgram = (top: GmailPart | undefined) =>
  !/^\s*(no\b|$)/i.test(header(top, "auto-submitted")) ||
  /^\s*(bulk|list|junk)\b/i.test(header(top, "precedence")) ||
  ["list-id", "feedback-id", "x-auto-response-suppress"].some((name) => header(top, name).trim());

/** An invitation, answer or cancellation written by a calendar. A file someone attached has no method. */
function fromCalendar(part: GmailPart, type: string) {
  if (type !== "text/calendar") return false;
  const method = /\bmethod\s*[=:]\s*"?(request|reply|cancel)\b/i;
  return method.test(header(part, "content-type")) || method.test(decodeBody(part));
}

/** Turns Gmail's nested description of a message into the few things the app needs. */
export function parseMessage(message: GmailMessage): ParsedMessage {
  const top = message.payload;
  const bodies: { html: string[]; text: string[] } = { html: [], text: [] };
  const files: ParsedFile[] = [];
  let automated =
    sentByProgram(top) || /^mailer-daemon@/i.test(people(header(top, "from"))[0]?.address ?? "");
  let calendar: string | null = null;
  const isReport = /report-type="?delivery-status/i.test(header(top, "content-type"));
  const fields: string[] = [];

  const visit = (part: GmailPart) => {
    const type = (part.mimeType ?? "").toLowerCase();
    const contentId = header(part, "content-id").replace(/^<|>$/g, "") || null;
    const attached = /^attachment/i.test(header(part, "content-disposition"));
    automated ||= fromCalendar(part, type);
    if (type === "text/calendar" && part.body?.data && !attached)
      calendar ??= clean(decodeBody(part)).slice(0, 500_000);
    if (type === "message/delivery-status") {
      // Gmail gives the lines of this part as text, or as the headers of the parts below it.
      const collect = (inner: GmailPart) => {
        fields.push((inner.headers ?? []).map((h) => `${h.name}: ${h.value}`).join("\n"));
        if (inner.body?.data) fields.push(decodeBody(inner));
        for (const child of inner.parts ?? []) collect(child);
      };
      collect(part);
      return;
    }
    if (part.filename || part.body?.attachmentId) {
      files.push({
        name: clean(decodeWords(part.filename || contentId || "Attachment")).slice(0, 255),
        mimeType: type || "application/octet-stream",
        size: part.body?.size ?? 0,
        partId: part.partId ?? null,
        // Only a picture shown inside the text counts as inline.
        contentId: contentId && !attached && type.startsWith("image/") ? contentId : null,
      });
      // A forwarded message is one file. Its insides are not this message's text.
      return;
    }
    if (type === "text/html") bodies.html.push(decodeBody(part));
    else if (type === "text/plain") bodies.text.push(decodeBody(part));
    if (type === "message/rfc822") return;
    for (const child of part.parts ?? []) visit(child);
  };
  if (top) visit(top);

  const plain = clean(bodies.text.join("\n\n"));
  const html = withoutPixels(clean(bodies.html.join(""))) || textToHtml(plain);
  const readable = withoutQuotes(htmlToText(html)) || withoutQuotes(tidyText(plain));
  const ids = `${header(top, "references")} ${header(top, "in-reply-to")}`.match(/<[^<>\s]+>/g);
  const sentAt = new Date(Number(message.internalDate) || Date.parse(header(top, "date")) || 0);
  return {
    externalId: message.id,
    externalThreadId: message.threadId,
    labels: message.labelIds ?? [],
    subject:
      clean(decodeWords(header(top, "subject")))
        .trim()
        .slice(0, 1000) || "No subject",
    from: people(header(top, "from"))[0] ?? { name: "Unknown sender", address: "" },
    to: people(header(top, "to")),
    cc: people(header(top, "cc")),
    sentAt,
    html,
    // Postgres can only search text up to a certain size.
    text: readable.slice(0, 200_000),
    unsubscribeUrl: unsubscribePage(header(top, "list-unsubscribe")),
    unsubscribe: unsubscribeWays(top),
    away: /^\s*auto-replied/i.test(header(top, "auto-submitted")),
    automated,
    rfcId: header(top, "message-id").match(/<[^<>\s]+>/)?.[0] ?? null,
    references: ids ? [...new Set(ids)].slice(-30).join(" ") : null,
    files,
    calendar,
    report:
      isReport || header(top, "x-failed-recipients")
        ? readReport({
            fields: fields.join("\n\n"),
            text: readable.slice(0, 4000),
            named: header(top, "x-failed-recipients"),
          })
        : [],
  };
}

/** Finds a part by its position, for downloading a file. */
export function findPart(part: GmailPart | undefined, partId: string): GmailPart | null {
  if (!part) return null;
  if (part.partId === partId) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, partId);
    if (found) return found;
  }
  return null;
}
