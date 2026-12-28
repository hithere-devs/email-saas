import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Db } from "../../db";
import { attachment, document, documentPart, mailbox, message, thread } from "../../db/schema";
import { gmailFor } from "../../gmail/connect";
import { findPart } from "../../gmail/parse";
import { findAttachment, ownedBy } from "../../mail/access";
import { readFile } from "../../mail/files";
import { type FeatureSettings, getFeature } from "../settings";
import { type DocumentKind, documentKinds, kindOf, matching } from "./kinds";
import { type Limits, type Reading, ReadProblem } from "./read";
import { readSafely } from "./reader";

export type Settings = FeatureSettings<"documents">;
/** A file in someone's mail, or one the person added. */
export type Source = { attachmentId: string } | { fileId: string };
export type Document = typeof document.$inferSelect;
type Contents = { name: string; mimeType: string; data: Uint8Array };
export type Deps = {
  /** Gets a file from the mail service. Tests bring their own. */
  fetchFile?: typeof fetchFromMail;
  read?: (file: Contents, limits: Limits) => Promise<Reading>;
};

const DAY = 86_400_000;
/** After this long a reader that said nothing is gone, and another one may try. */
const CLAIM = 2 * 60_000;
/** How often fetching a file is tried by itself, each time after a longer rest. */
const ATTEMPTS = 5;
const NOT_FETCHED = "The file could not be fetched. Try again in a moment.";

export const allowed = (settings: Settings) => documentKinds.filter((kind) => settings[kind]);

const describe = (source: Source): SQL =>
  "attachmentId" in source
    ? eq(document.attachmentId, source.attachmentId)
    : eq(document.fileId, source.fileId);

/** The file itself, wherever it is kept. Null when it is not theirs, or no longer there. */
export async function fetchFromMail(
  db: Db,
  userId: string,
  source: Source,
): Promise<Contents | null> {
  if ("fileId" in source) return readFile(db, userId, source.fileId);
  const found = await findAttachment(db, userId, source.attachmentId);
  if (!found) return null;
  const { name, mimeType, partId, externalId, box } = found;
  if (found.fileId) return readFile(db, userId, found.fileId);
  if (!partId || !externalId) return null;
  const client = gmailFor(box);
  const part = findPart((await client.message(externalId)).payload, partId);
  const data =
    part?.body?.data ??
    (part?.body?.attachmentId &&
      (await client.attachment(externalId, part.body.attachmentId)).data);
  return data ? { name, mimeType, data: Buffer.from(data, "base64url") } : null;
}

/** Its name, type and size, without the contents. Also checks that it is theirs. */
export async function aboutFile(db: Db, userId: string, source: Source) {
  if ("fileId" in source) {
    const { listFiles } = await import("../../mail/files");
    const [found] = await listFiles(db, userId, [source.fileId]);
    return found ? { ...found, threadId: null, mailboxId: null, subject: null } : null;
  }
  const [found] = await db
    .select({
      id: attachment.id,
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: attachment.size,
      threadId: thread.id,
      mailboxId: thread.mailboxId,
      subject: thread.subject,
    })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(and(eq(attachment.id, source.attachmentId), ownedBy(db, userId, thread.mailboxId)));
  return found ?? null;
}

const megabyte = 1_000_000;
function refuse(file: { name: string; mimeType: string; size: number }, settings: Settings) {
  const kind = kindOf(file.name, file.mimeType);
  if (!kind) return "This kind of file can't be read here.";
  if (!settings[kind]) return "Reading this kind of file is turned off in the settings.";
  if (file.size > settings.maxMb * megabyte)
    return `This file is larger than ${settings.maxMb} MB, the most you chose to read.`;
  return null;
}

/** Takes a file for this reader. Another one that is busy with it keeps it until its time is up. */
async function claim(
  db: Db,
  userId: string,
  source: Source,
  askedBy: Document["askedBy"],
  again: boolean,
) {
  const now = new Date();
  const [made] = await db
    .insert(document)
    .values({ userId, ...source, state: "reading", askedBy, claimedAt: now })
    .onConflictDoNothing()
    .returning();
  if (made) return made;
  const [taken] = await db
    .update(document)
    .set({ state: "reading", claimedAt: now, problem: null, retryAt: null })
    .where(
      and(
        describe(source),
        eq(document.userId, userId),
        or(
          and(
            eq(document.state, "reading"),
            lt(document.claimedAt, new Date(now.getTime() - CLAIM)),
          ),
          inArray(document.state, again ? ["failed", "forgotten", "ready"] : ["forgotten"]),
        ),
      ),
    )
    .returning();
  return taken ?? null;
}

export const findDocument = async (db: Db, userId: string, source: Source) =>
  (
    await db
      .select()
      .from(document)
      .where(and(describe(source), eq(document.userId, userId)))
  )[0] ?? null;

/**
 * What is inside a file, read now if that has not happened before. A problem comes back as part of
 * the answer, because it is about the file and not about this server.
 */
export async function openDocument(
  db: Db,
  userId: string,
  source: Source,
  settings: Settings,
  {
    askedBy = "person",
    again = false,
    fetchFile = fetchFromMail,
    read,
  }: { askedBy?: Document["askedBy"]; again?: boolean } & Deps = {},
): Promise<Document | null> {
  const about = await aboutFile(db, userId, source);
  if (!about) return null;
  const known = await findDocument(db, userId, source);
  if (known?.state === "ready" && !again) return known;
  // What is wrong with the file itself stays wrong. A mail service may answer the next time.
  const retry = again || Boolean(known?.retryAt);
  if (known?.state === "failed" && !retry) return known;
  const refused = refuse(about, settings);
  if (refused)
    return {
      ...source,
      id: known?.id ?? "",
      state: "failed",
      problem: refused,
      kind: kindOf(about.name, about.mimeType),
    } as Document;
  const mine = await claim(db, userId, source, askedBy, retry);
  if (!mine) return waitFor(db, userId, source);
  const limits = { pages: settings.maxPages, rows: settings.maxRows };
  try {
    const contents = await fetchFile(db, userId, source);
    if (!contents) throw new ReadProblem("This file is no longer there.");
    if (contents.data.length > settings.maxMb * megabyte * 1.1)
      throw new ReadProblem(
        `This file is larger than ${settings.maxMb} MB, the most you chose to read.`,
      );
    // The name that was checked is the one that decides how it is read.
    const file = { name: about.name, mimeType: about.mimeType, data: contents.data };
    const reading = await (read
      ? read(file, limits)
      : readSafely(file, limits, { person: askedBy === "person" }));
    return await keep(db, mine.id, reading);
  } catch (error) {
    const about = error instanceof ReadProblem;
    if (!about) console.error("A file could not be fetched for reading:", error);
    const attempts = mine.attempts + 1;
    const rest = attempts < ATTEMPTS ? new Date(Date.now() + 2 ** attempts * 60_000) : null;
    const [failed] = await db
      .update(document)
      .set({
        state: "failed",
        problem: about ? error.message : NOT_FETCHED,
        retryAt: about ? null : rest,
        attempts,
        claimedAt: null,
        readAt: new Date(),
      })
      .where(eq(document.id, mine.id))
      .returning();
    return failed ?? null;
  }
}

/** Someone else is reading the same file, so there is only the end to wait for. */
async function waitFor(db: Db, userId: string, source: Source) {
  for (let i = 0; i < 120; i++) {
    const found = await findDocument(db, userId, source);
    if (found?.state !== "reading") return found;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return findDocument(db, userId, source);
}

async function keep(db: Db, documentId: string, reading: Reading) {
  return db.transaction(async (tx) => {
    await tx.delete(documentPart).where(eq(documentPart.documentId, documentId));
    for (let i = 0; i < reading.parts.length; i += 50)
      await tx.insert(documentPart).values(
        reading.parts.slice(i, i + 50).map((part, n) => ({
          documentId,
          position: i + n,
          name: part.name,
          text: part.text,
          rows: part.rows ?? null,
          first: part.first ?? null,
        })),
      );
    const { kind, total, cut, note } = reading;
    const [saved] = await tx
      .update(document)
      .set({
        state: "ready",
        kind,
        total,
        cut,
        note,
        problem: null,
        claimedAt: null,
        readAt: new Date(),
      })
      .where(eq(document.id, documentId))
      .returning();
    return saved ?? null;
  });
}

/** The parts of a file without their contents: its pages, or its sheets with their rows. */
export async function outline(db: Db, documentId: string) {
  return db
    .select({
      position: documentPart.position,
      name: documentPart.name,
      first: documentPart.first,
      rows: sql<number>`coalesce(jsonb_array_length(${documentPart.rows}), 0)::int`,
      columns: sql<number>`coalesce((select max(jsonb_array_length(r.value)) from jsonb_array_elements(${documentPart.rows}) r), 0)::int`,
      length: sql<number>`length(${documentPart.text})::int`,
    })
    .from(documentPart)
    .where(eq(documentPart.documentId, documentId))
    .orderBy(asc(documentPart.position));
}
/** The contents of some parts, in order. The caller has checked whose document it is. */
export const partsOf = (db: Db, documentId: string, from = 0, most = 5000) =>
  db
    .select({
      position: documentPart.position,
      name: documentPart.name,
      text: documentPart.text,
      rows: documentPart.rows,
      first: documentPart.first,
    })
    .from(documentPart)
    .where(and(eq(documentPart.documentId, documentId), gte(documentPart.position, from)))
    .orderBy(asc(documentPart.position))
    .limit(most);

export async function ownDocument(db: Db, userId: string, id: string) {
  const [found] = await db
    .select()
    .from(document)
    .where(and(eq(document.id, id), eq(document.userId, userId)));
  // Mail of a mailbox that was handed to someone else is no longer theirs to read.
  if (!found) return null;
  const source = found.attachmentId
    ? { attachmentId: found.attachmentId }
    : { fileId: found.fileId as string };
  return (await aboutFile(db, userId, source)) ? found : null;
}

/* Reading by itself. */

/** Mail whose files may be read without being asked, in the way the person set it up. */
function mayRead(userId: string, settings: Settings, now: Date) {
  const kinds = matching(allowed(settings));
  const { mailboxIds } = settings;
  return and(
    eq(mailbox.userId, userId),
    mailboxIds ? inArray(mailbox.id, mailboxIds.length ? mailboxIds : [""]) : undefined,
    sql`${thread.status} <> 'trash'`,
    settings.sent ? undefined : eq(message.outgoing, false),
    settings.automatic
      ? undefined
      : and(eq(message.automated, false), isNull(message.unsubscribeUrl)),
    gte(message.sentAt, new Date(now.getTime() - settings.backDays * DAY)),
    isNull(attachment.contentId),
    sql`${attachment.size} <= ${settings.maxMb * megabyte}`,
    sql`(${attachment.partId} is not null or ${attachment.fileId} is not null)`,
    or(
      sql`lower(${attachment.name}) ~ ${kinds.name}`,
      inArray(sql`lower(${attachment.mimeType})`, kinds.types.length ? kinds.types : [""]),
    ),
  );
}

export async function readToday(db: Db, userId: string, now = new Date()) {
  const [found] = await db
    .select({ count: count() })
    .from(document)
    .where(
      and(
        eq(document.userId, userId),
        eq(document.askedBy, "arrival"),
        gte(document.createdAt, new Date(now.getTime() - DAY)),
      ),
    );
  return found?.count ?? 0;
}

/** Reads the newest file that has not been read. Returns false when there is none for now. */
export async function readNext(
  db: Db,
  userId: string,
  settings: Settings,
  { now = new Date(), threadId, ...deps }: { now?: Date; threadId?: string } & Deps = {},
) {
  if (settings.when !== "arrival" || !allowed(settings).length) return false;
  if ((await readToday(db, userId, now)) >= settings.perDay) return false;
  const [next] = await db
    .select({ id: attachment.id, name: attachment.name, mimeType: attachment.mimeType })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .leftJoin(document, and(eq(document.attachmentId, attachment.id), eq(document.userId, userId)))
    .where(
      and(
        mayRead(userId, settings, now),
        or(
          isNull(document.id),
          lt(document.retryAt, now),
          and(
            eq(document.state, "reading"),
            lt(document.claimedAt, new Date(now.getTime() - CLAIM)),
          ),
        ),
        threadId ? eq(thread.id, threadId) : undefined,
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(1);
  if (!next) return false;
  const done = await openDocument(db, userId, { attachmentId: next.id }, settings, {
    askedBy: "arrival",
    ...deps,
  });
  // While the mail service does not answer, there is no point in going on at once.
  return Boolean(done && !done.retryAt);
}

/** Removes the words of files after the time the person chose. The files themselves stay. */
export async function forgetOld(db: Db, userId: string, settings: Settings, now = new Date()) {
  if (!settings.keepDays) return 0;
  return forget(db, userId, lt(document.readAt, new Date(now.getTime() - settings.keepDays * DAY)));
}
export async function forget(db: Db, userId: string, which?: SQL) {
  const old = await db
    .update(document)
    // The row stays, so the file is not read by itself again right away.
    .set({ state: "forgotten", note: null })
    .where(and(eq(document.userId, userId), inArray(document.state, ["ready", "failed"]), which))
    .returning({ id: document.id });
  for (let i = 0; i < old.length; i += 500)
    await db.delete(documentPart).where(
      inArray(
        documentPart.documentId,
        old.slice(i, i + 500).map((d) => d.id),
      ),
    );
  return old.length;
}

/* For AI that reads or answers a conversation. */

const EXTRACT = { short: 1500, long: 6000 };
const MOST_FILES = 4;

/**
 * Adds the beginning of the files to the messages they came with. While the feature is off, or not
 * used for this, the messages come back as they are.
 */
export async function withFileText<M extends { id: string }>(
  db: Db,
  userId: string,
  threadId: string,
  messages: M[],
  deps: Deps = {},
): Promise<(M & { files?: { name: string; text: string }[] })[]> {
  const { on, settings } = await getFeature(db, userId, "documents");
  if (!on || !settings.inAnswers || !messages.length) return messages;
  // Mail that has just come in may be read by AI before its files had their turn.
  for (let i = 0; i < MOST_FILES; i++)
    if (!(await readNext(db, userId, settings, { threadId, ...deps }).catch(() => false))) break;
  const kinds = allowed(settings);
  const rows = await db
    .select({
      messageId: attachment.messageId,
      name: attachment.name,
      kind: document.kind,
      cut: document.cut,
      text: sql<string>`(
        select string_agg(case when p.name = '' then p.text else p.name || E':\n' || p.text end, E'\n\n' order by p.position)
        from document_part p where p.document_id = "document"."id" and p.position < 20
      )`,
    })
    .from(document)
    .innerJoin(attachment, eq(attachment.id, document.attachmentId))
    .innerJoin(message, eq(message.id, attachment.messageId))
    .where(
      and(eq(message.threadId, threadId), eq(document.userId, userId), eq(document.state, "ready")),
    )
    .orderBy(desc(message.sentAt))
    .limit(MOST_FILES);
  const files = rows.filter((row) => row.text?.trim() && kinds.includes(row.kind as DocumentKind));
  if (!files.length) return messages;
  const most = EXTRACT[settings.extract];
  return messages.map((m) => {
    const own = files.filter((f) => f.messageId === m.id);
    if (!own.length) return m;
    return {
      ...m,
      files: own.map(({ name, text }) => ({
        name,
        text: text.length > most ? `${text.slice(0, most)}...` : text,
      })),
    };
  });
}

/** Numbers for the settings page. */
export async function documentStats(db: Db, userId: string) {
  const [found] = await db
    .select({
      files: sql<number>`(count(*) filter (where ${document.state} = 'ready'))::int`,
      failed: sql<number>`(count(*) filter (where ${document.state} = 'failed'))::int`,
    })
    .from(document)
    .where(eq(document.userId, userId));
  return {
    files: found?.files ?? 0,
    failed: found?.failed ?? 0,
    today: await readToday(db, userId),
  };
}
