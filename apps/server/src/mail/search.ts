import { and, desc, eq, gte, ilike, isNotNull, isNull, lt, type SQL, sql } from "drizzle-orm";
import type { Embedder } from "../ai/model";
import type { Db } from "../db";
import { message, thread } from "../db/schema";
import { inView, starredFor, unreadFor } from "./access";
import { type MailQuery, parseQuery } from "./query";

const CANDIDATES = 50;
/** Reciprocal rank fusion constant. 60 is the value from the original paper. */
const RRF_K = 60;
/** Cosine distance above which a match by meaning is treated as unrelated. */
const MAX_DISTANCE = 0.55;

export type SearchHit = {
  messageId: string;
  threadId: string;
  mailboxId: string;
  subject: string;
  from: { name: string; address: string };
  sentAt: Date;
  excerpt: string;
  text: string;
};

function filters(query: MailQuery, userId: string): (SQL | undefined)[] {
  const like = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;
  return [
    sql`${thread.status} not in ('trash', 'spam')`,
    query.from ? ilike(sql`${message.from}::text`, like(query.from)) : undefined,
    query.to ? ilike(sql`${message.to}::text`, like(query.to)) : undefined,
    query.label ? sql`${query.label} = any(${thread.labels})` : undefined,
    query.before ? lt(message.sentAt, query.before) : undefined,
    query.after ? gte(message.sentAt, query.after) : undefined,
    query.hasAttachment ? eq(thread.hasAttachments, true) : undefined,
    query.unread ? unreadFor(userId) : undefined,
    query.starred ? starredFor(userId) : undefined,
  ];
}

/** Turns words into a prefix query, so "lis" already finds "Lisbon" while typing. */
function prefixQuery(text: string, anyWord: boolean) {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.map((word) => `${word}:*`).join(anyWord ? " | " : " & ");
}

const filler = new Set(
  "a about an and any are at be been by can did do does email emails for from get got had has have how i in is it mail me my of on or our send sent should tell that the their them there they this to was we were what when where which who whom why will with would you your".split(
    " ",
  ),
);

/** The words worth searching for in a question like "When is my flight to Lisbon?" */
export function searchTerms(question: string) {
  const words = question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const useful = words.filter((word) => word.length > 1 && !filler.has(word));
  return (useful.length ? useful : words).join(" ");
}

/**
 * Finds mail by words and by meaning, then merges both rankings.
 * With no embedding model it is a plain word search.
 */
export async function searchMail(
  db: Db,
  userId: string,
  input: string,
  {
    embed,
    limit = 20,
    anyWord = false,
    meaning,
    mailboxId,
  }: {
    embed?: Embedder | null;
    limit?: number;
    /** Match any of the words instead of all of them. */
    anyWord?: boolean;
    /** The full sentence to compare by meaning, when it differs from the words. */
    meaning?: string;
    mailboxId?: string;
  } = {},
): Promise<SearchHit[]> {
  const query = parseQuery(input);
  const hasFilters = Object.keys(query).length > 1;
  if (!query.text && !hasFilters) return [];

  const scope = and(inView(db, userId, mailboxId, thread.mailboxId), ...filters(query, userId));
  const columns = {
    messageId: message.id,
    threadId: message.threadId,
    mailboxId: thread.mailboxId,
    subject: message.subject,
    from: message.from,
    sentAt: message.sentAt,
    text: message.text,
  };
  const base = () =>
    db.select(columns).from(message).innerJoin(thread, eq(thread.id, message.threadId));

  const prefix = prefixQuery(query.text, anyWord);
  const byWords = async () => {
    if (!prefix)
      return hasFilters && !query.text
        ? base().where(scope).orderBy(desc(message.sentAt)).limit(CANDIDATES)
        : [];
    // Names are indexed without stemming and text with it, so match either form.
    const tsquery = sql`(to_tsquery('english', ${prefix}) || to_tsquery('simple', ${prefix}))`;
    return base()
      .where(and(scope, sql`${message.search} @@ ${tsquery}`))
      .orderBy(sql`ts_rank_cd(${message.search}, ${tsquery}) desc`, desc(message.sentAt))
      .limit(CANDIDATES);
  };
  const byMeaning = async () => {
    if (!embed || !query.text) return [];
    try {
      const [vector] = await embed([meaning ?? query.text]);
      const distance = sql`${message.embedding} <=> ${JSON.stringify(vector)}::vector`;
      return await base()
        .where(and(scope, isNotNull(message.embedding), sql`${distance} < ${MAX_DISTANCE}`))
        .orderBy(distance)
        .limit(CANDIDATES);
    } catch (error) {
      console.error("Search by meaning is unavailable:", error);
      return [];
    }
  };

  const rankings = await Promise.all([byWords(), byMeaning()]);
  const scores = new Map<string, { score: number; row: (typeof rankings)[0][number] }>();
  for (const ranking of rankings) {
    ranking.forEach((row, index) => {
      const entry = scores.get(row.messageId) ?? { score: 0, row };
      entry.score += 1 / (RRF_K + index + 1);
      scores.set(row.messageId, entry);
    });
  }

  // One result per thread: its best message.
  const seen = new Set<string>();
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .filter(({ row }) => !seen.has(row.threadId) && seen.add(row.threadId))
    .slice(0, limit)
    .map(({ row }) => ({ ...row, excerpt: excerpt(row.text, query.text) }));
}

function excerpt(text: string, term: string) {
  const flat = text.replace(/\s+/g, " ").trim();
  const word = term.match(/[\p{L}\p{N}]+/u)?.[0]?.toLowerCase();
  const hit = word ? flat.toLowerCase().indexOf(word) : -1;
  const start = hit > 60 ? flat.indexOf(" ", hit - 50) + 1 : 0;
  return `${start ? "..." : ""}${flat.slice(start, start + 160)}`;
}

/** Fills in missing vectors a batch at a time. Returns how many were added. */
export async function embedPending(db: Db, embed: Embedder, batch = 32) {
  const pending = await db
    .select({ id: message.id, subject: message.subject, text: message.text })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(and(isNull(message.embedding), sql`${thread.status} <> 'spam'`))
    .limit(batch);
  if (!pending.length) return 0;
  const vectors = await embed(pending.map((m) => `${m.subject}\n\n${m.text}`.slice(0, 6000)));
  for (const [index, row] of pending.entries()) {
    await db.update(message).set({ embedding: vectors[index] }).where(eq(message.id, row.id));
  }
  return pending.length;
}
