import { and, eq, inArray, like, lt, sql } from "drizzle-orm";
import type { Db } from "../db";
import { attachment, file, outgoing } from "../db/schema";

/** Gmail accepts 25 MB for a whole message, and files grow by a third on the way. */
export const MAX_FILES_BYTES = 20 * 1024 * 1024;

export type FileInfo = { id: string; name: string; mimeType: string; size: number };
const info = { id: file.id, name: file.name, mimeType: file.mimeType, size: file.size };

export async function saveFile(
  db: Db,
  userId: string,
  upload: { name: string; mimeType: string; data: Buffer },
): Promise<FileInfo> {
  const [saved] = await db
    .insert(file)
    .values({
      userId,
      // A name is shown and sent to others, so it must not carry a path or hidden characters.
      name:
        upload.name
          .split(/[\\/]/)
          .at(-1)
          // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what is removed
          ?.replace(/[\u0000-\u001f\u007f]/g, "")
          .slice(0, 200)
          .trim() || "File",
      mimeType: /^[\w.+-]+\/[\w.+-]+$/.test(upload.mimeType)
        ? upload.mimeType
        : "application/octet-stream",
      size: upload.data.length,
      data: upload.data,
    })
    .returning(info);
  if (!saved) throw new Error("The file was not saved.");
  return saved;
}

/** Details of someone's own files, in the order asked for. Others are left out. */
export async function listFiles(db: Db, userId: string, ids: string[]): Promise<FileInfo[]> {
  if (!ids.length) return [];
  const rows = await db
    .select(info)
    .from(file)
    .where(and(eq(file.userId, userId), inArray(file.id, ids)));
  return ids.flatMap((id) => rows.find((row) => row.id === id) ?? []);
}

export async function readFile(db: Db, userId: string, id: string) {
  const [found] = await db
    .select()
    .from(file)
    .where(and(eq(file.id, id), eq(file.userId, userId)));
  return found ?? null;
}

/** The agent names files by the start of their ID. Only their owner's files are ever looked at. */
export async function readFileByStart(db: Db, userId: string, start: string) {
  if (!/^[\da-f-]{8,36}$/i.test(start)) return null;
  const [found] = await db
    .select()
    .from(file)
    .where(and(like(file.id, `${start}%`), eq(file.userId, userId)))
    .limit(1);
  return found ?? null;
}

/** Removes a file that was not sent. Sent files belong to their message. */
export async function removeFile(db: Db, userId: string, id: string) {
  const [gone] = await db
    .delete(file)
    .where(and(eq(file.id, id), eq(file.userId, userId), unsent))
    .returning({ id: file.id });
  return Boolean(gone);
}

const unsent = sql`not exists (select 1 from ${attachment} a where a.file_id = ${file}.id)`;

/** Clears files that were added to a message and then left behind. */
export const removeLeftoverFiles = (db: Db, now = new Date()) =>
  db
    .delete(file)
    .where(
      and(
        lt(file.createdAt, new Date(now.getTime() - 2 * 86_400_000)),
        unsent,
        sql`not exists (select 1 from ${outgoing} o where ${file}.id = any(o.file_ids) and o.status <> 'sent')`,
      ),
    );
