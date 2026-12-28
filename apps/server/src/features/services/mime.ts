import type { FetchMessageObject, MessageStructureObject } from "imapflow";
import type { Person } from "../../db/schema";
import type { GmailMessage, GmailPart } from "../../gmail/client";

/*
 * IMAP and Outlook describe a message in their own ways. Both are put into the shape that Gmail
 * uses, so one reader (gmail/parse.ts) understands mail from everywhere: quotes, invitations,
 * failure reports, pictures in the text.
 */

/** Enough for any text a person would read. */
export const TEXT_BYTES = 2 * 1024 * 1024;

export const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** Undoes what mail does to bytes on the way. */
export function decodeTransfer(data: Buffer, encoding = "") {
  const kind = encoding.toLowerCase();
  if (kind === "base64")
    return Buffer.from(data.toString("latin1").replace(/[^A-Za-z0-9+/]/g, ""), "base64");
  if (kind !== "quoted-printable") return data;
  const text = data
    .toString("latin1")
    .replace(/[ \t]+(?=\r?\n)/g, "")
    .replace(/=\r?\n/g, "");
  return Buffer.from(
    text.replace(/=([0-9A-F]{2})/gi, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    ),
    "latin1",
  );
}

export function readHeaders(raw: Buffer) {
  // Old servers and some senders write other alphabets straight into the headers.
  const utf8 = raw.toString("utf8");
  const text = utf8.includes("\uFFFD") ? raw.toString("latin1") : utf8;
  return text
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)
    .flatMap((line) => {
      const [, name, value] = line.match(/^([!-9;-~]+)\s*:\s*(.*)$/) ?? [];
      return name ? [{ name, value: value ?? "" }] : [];
    });
}

const quoted = (value: string) => `"${value.replace(/["\\\r\n]/g, "")}"`;
export const asHeader = ({ name, address }: Person) =>
  name.trim() ? `${quoted(name)} <${address}>` : `<${address}>`;

const readable = /^(text\/(html|plain|calendar|rfc822-headers)|message\/delivery-status)$/;
const fileName = (node: MessageStructureObject) =>
  node.dispositionParameters?.filename ?? node.parameters?.name ?? "";
const attached = (node: MessageStructureObject) => node.disposition?.toLowerCase() === "attachment";
const isText = (node: MessageStructureObject) =>
  readable.test(node.type.toLowerCase()) && !attached(node) && !fileName(node);

/** A message with a single part has no number for it. IMAP calls it 1. */
const numberOf = (node: MessageStructureObject) => node.part || "1";

/** The parts that hold what a person reads. Files stay where they are until someone opens them. */
export function textParts(node: MessageStructureObject): MessageStructureObject[] {
  if (node.type.toLowerCase() === "message/rfc822") return [];
  if (node.childNodes?.length) return node.childNodes.flatMap(textParts);
  return isText(node) ? [node] : [];
}

/** The part of a report that says which message it is about. */
function original(node: MessageStructureObject): string | null {
  if (node.envelope?.messageId) return node.envelope.messageId;
  for (const child of node.childNodes ?? []) {
    const found = original(child);
    if (found) return found;
  }
  return null;
}

function toPart(
  node: MessageStructureObject,
  bodies: Map<string, Buffer>,
  files: boolean,
): GmailPart {
  const number = numberOf(node);
  const body = bodies.get(number);
  const name = fileName(node);
  const parameters = Object.entries(node.parameters ?? {})
    .map(([key, value]) => `; ${key}=${quoted(String(value))}`)
    .join("");
  // Without a name, a file would be taken for text or left out.
  const isFile = !node.childNodes?.length && !isText(node);
  return {
    partId: files ? number : undefined,
    mimeType: node.type.toLowerCase(),
    filename: name,
    headers: [
      { name: "Content-Type", value: `${node.type}${parameters}` },
      ...(node.disposition ? [{ name: "Content-Disposition", value: node.disposition }] : []),
      ...(node.id ? [{ name: "Content-ID", value: node.id }] : []),
    ],
    body: {
      size: decodedSize(node),
      ...(body && { data: b64(decodeTransfer(body, node.encoding)) }),
      ...((isFile || (attached(node) && !node.childNodes?.length)) && { attachmentId: number }),
    },
    parts:
      node.type.toLowerCase() === "message/rfc822"
        ? undefined
        : node.childNodes?.map((child) => toPart(child, bodies, files)),
  };
}
const decodedSize = (node: MessageStructureObject) =>
  Math.round((node.size ?? 0) * (node.encoding?.toLowerCase() === "base64" ? 0.73 : 1));

/** `files` is false for mail that is too large: its files are listed and stay there. */
export function fromImap(
  mail: FetchMessageObject,
  bodies: Map<string, Buffer>,
  { id, labels, files }: { id: string; labels: string[]; files: boolean },
): GmailMessage {
  const structure = mail.bodyStructure ?? { type: "text/plain" };
  const top = toPart(structure, bodies, files);
  const headers = readHeaders(mail.headers ?? Buffer.alloc(0));
  const date = headers.find((h) => h.name.toLowerCase() === "date")?.value;
  const about = /report/i.test(structure.type) ? original(structure) : null;
  return {
    id,
    threadId: id,
    labelIds: labels,
    internalDate: String(whenSent(date, new Date(mail.internalDate ?? Date.now())).getTime()),
    payload: {
      ...top,
      headers: [
        ...headers.filter((h) => !/^content-(type|disposition|id)$/i.test(h.name)),
        ...(about ? [{ name: "References", value: about }] : []),
        ...(top.headers ?? []),
      ],
    },
  };
}

/**
 * Mail that was moved from another service arrived there on the day of the move, so its own date is
 * better. A date in the future is not believed.
 */
export function whenSent(header: string | undefined, arrived: Date) {
  const at = header ? new Date(header.replace(/\([^)]*\)/g, "")) : null;
  const usable = at && !Number.isNaN(at.getTime()) && at.getTime() > 0;
  return usable && at.getTime() < arrived.getTime() + 3_600_000 ? at : arrived;
}
