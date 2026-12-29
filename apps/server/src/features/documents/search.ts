import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { attachment, document, documentPart, message, thread } from "../../db/schema";
import { inView } from "../../mail/access";

const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];

/** The words around the first hit, so a result shows why it is there. */
export function around(text: string, term: string, length = 170) {
  const flat = text.replace(/\s+/g, " ").trim();
  const low = flat.toLowerCase();
  const hits = [term.trim().toLowerCase(), ...words(term.toLowerCase())]
    .filter(Boolean)
    .map((word) => low.indexOf(word))
    .filter((at) => at >= 0);
  const at = hits[0] ?? 0;
  const start = at > 60 ? flat.indexOf(" ", at - 50) + 1 : 0;
  return `${start ? "..." : ""}${flat.slice(start, start + length)}${start + length < flat.length ? "..." : ""}`;
}

/** Finds files in mail by the words inside them, the best part of each file first. */
export async function searchFiles(
  db: Db,
  userId: string,
  text: string,
  { mailboxId, limit = 8 }: { mailboxId?: string; limit?: number } = {},
) {
  // Filters like from:maya are about mail, and say nothing about what is inside a file.
  const prefix = words(text.replace(/\b\w+:("[^"]*"|\S+)/g, " "))
    .map((word) => `${word}:*`)
    .join(" & ");
  if (!prefix) return [];
  const query = sql`(to_tsquery('english', ${prefix}) || to_tsquery('simple', ${prefix}))`;
  const rows = await db
    .select({
      attachmentId: attachment.id,
      threadId: thread.id,
      mailboxId: thread.mailboxId,
      name: attachment.name,
      part: documentPart.name,
      position: documentPart.position,
      subject: thread.subject,
      from: message.from,
      sentAt: message.sentAt,
      text: documentPart.text,
    })
    .from(documentPart)
    .innerJoin(document, eq(document.id, documentPart.documentId))
    .innerJoin(attachment, eq(attachment.id, document.attachmentId))
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        inView(db, userId, mailboxId, thread.mailboxId),
        eq(document.userId, userId),
        sql`${thread.status} not in ('trash', 'spam')`,
        sql`${documentPart.search} @@ ${query}`,
      ),
    )
    .orderBy(sql`ts_rank_cd(${documentPart.search}, ${query}) desc`, desc(message.sentAt))
    .limit(60);
  const seen = new Set<string>();
  return rows
    .filter((row) => !seen.has(row.attachmentId) && seen.add(row.attachmentId))
    .slice(0, limit)
    .map(({ text: whole, ...row }) => ({ ...row, excerpt: around(whole, text) }));
}

const MOST_MATCHES = 200;
/** Every place in one file where some words stand, exactly as typed. */
export async function findInside(db: Db, documentId: string, term: string) {
  const wanted = term.trim().toLowerCase();
  if (!wanted) return { matches: [], more: false };
  const like = `%${wanted.replace(/[\\%_]/g, "\\$&")}%`;
  const parts = await db
    .select()
    .from(documentPart)
    .where(
      and(
        eq(documentPart.documentId, documentId),
        sql`(lower(${documentPart.text}) like ${like} or lower(${documentPart.rows}::text) like ${like})`,
      ),
    )
    .orderBy(asc(documentPart.position))
    .limit(MOST_MATCHES);
  const matches: { position: number; name: string; row: number | null; excerpt: string }[] = [];
  for (const part of parts) {
    if (part.rows) {
      for (const [i, row] of part.rows.entries()) {
        const cell = row.find((c) => c.toLowerCase().includes(wanted));
        if (cell === undefined) continue;
        const [name = ""] = row;
        const excerpt = name && name !== cell ? `${name}: ${cell}` : cell;
        matches.push({
          position: part.position,
          name: part.name,
          row: (part.first ?? 1) + i,
          excerpt: around(excerpt, term, 110),
        });
      }
    } else {
      const low = part.text.toLowerCase();
      for (let at = low.indexOf(wanted); at >= 0; at = low.indexOf(wanted, at + wanted.length))
        matches.push({
          position: part.position,
          name: part.name,
          row: null,
          excerpt: around(part.text.slice(Math.max(0, at - 40), at + 100), term, 110),
        });
    }
    if (matches.length > MOST_MATCHES) break;
  }
  return { matches: matches.slice(0, MOST_MATCHES), more: matches.length > MOST_MATCHES };
}
