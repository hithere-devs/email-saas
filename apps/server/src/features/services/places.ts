import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  type FolderRole,
  mailbox,
  type mailConnection,
  mailFolder,
  mailPlace,
  message,
  thread,
} from "../../db/schema";
import { applyLabels } from "../../mail/incoming";
import type { Mailbox } from "../../mail/service";

/*
 * What Outlook and IMAP have in common: mail lies in folders, and moving it is how it is filed.
 * Gmail has labels instead, and the app thinks in those. This keeps track of what lies where and
 * translates.
 */

export type Connection = typeof mailConnection.$inferSelect;
export type Folder = typeof mailFolder.$inferSelect;
export type Place = typeof mailPlace.$inferSelect;
export type NewPlace = Pick<Place, "uid" | "key" | "unread" | "starred" | "receivedAt">;

const MAIN: FolderRole[] = ["inbox", "sent", "archive", "trash", "all"];
/** Never brought in: drafts are not mail yet. */
const NEVER: FolderRole[] = ["drafts", "skip", "gone"];
/** Mail that left one folder gets this long to turn up in another before it counts as deleted. */
const GRACE_MINUTES = 3;

export const isMain = (role: FolderRole) => MAIN.includes(role);

/** Whether mail from a folder comes in. A folder that copies everything makes the others doubles. */
export function isWatched(
  folder: { role: FolderRole; watched?: boolean },
  mode: Connection["folders"],
  hasAll: boolean,
) {
  if (NEVER.includes(folder.role)) return false;
  if (isMain(folder.role) || folder.role === "junk") return true;
  if (mode === "chosen") return folder.watched ?? false;
  return mode === "all" && !hasAll;
}

const order: FolderRole[] = ["inbox", "sent", "archive", "all", "other", "trash", "junk"];
export async function listFolders(db: Db, mailboxId: string) {
  const rows = await db
    .select()
    .from(mailFolder)
    .where(eq(mailFolder.mailboxId, mailboxId))
    .orderBy(asc(mailFolder.name));
  return rows.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
}

/** Compares the folders there with the ones known here. */
export async function saveFolders(
  db: Db,
  mailboxId: string,
  mode: Connection["folders"],
  found: { externalId: string; name: string; role: FolderRole }[],
) {
  const known = await listFolders(db, mailboxId);
  const hasAll = found.some((f) => f.role === "all");
  for (const { externalId, name, role } of found) {
    const before = known.find((f) => f.externalId === externalId);
    const watched = isWatched({ role, watched: before?.watched }, mode, hasAll);
    if (!before)
      await db
        .insert(mailFolder)
        .values({ mailboxId, externalId, name, role, watched })
        .onConflictDoNothing();
    else if (before.name !== name || before.role !== role || before.watched !== watched)
      await db
        .update(mailFolder)
        .set({ name, role, watched, ...(watched !== before.watched && { state: {} }) })
        .where(eq(mailFolder.id, before.id));
    // Its mail was only here because of this folder.
    if (before?.watched && !watched) await leaveFolder(db, before.id);
  }
  for (const folder of known) {
    if (folder.role === "gone" || found.some((f) => f.externalId === folder.externalId)) continue;
    await db
      .update(mailFolder)
      .set({ role: "gone", watched: false })
      .where(eq(mailFolder.id, folder.id));
    await leaveFolder(db, folder.id);
  }
  return listFolders(db, mailboxId);
}
const leaveFolder = (db: Db, folderId: string) =>
  db
    .update(mailPlace)
    .set({ goneAt: new Date(), uid: sql`'old-' || ${mailPlace.id}` })
    .where(and(eq(mailPlace.folderId, folderId), isNull(mailPlace.goneAt)));

/** Its mail no longer comes in. What is here already stays, as filed mail. */
export async function stopWatching(db: Db, folderId: string) {
  await db.update(mailFolder).set({ watched: false, state: {} }).where(eq(mailFolder.id, folderId));
  await leaveFolder(db, folderId);
}

/** The numbers of a folder were given out anew, so what is known by the old ones means nothing. */
export const forgetNumbers = leaveFolder;

export const saveState = (db: Db, folder: Folder, state: Folder["state"]) =>
  db.update(mailFolder).set({ state }).where(eq(mailFolder.id, folder.id));

/** What lies in a folder and is still there, newest first. */
export const livePlaces = (db: Db, folderId: string) =>
  db
    .select()
    .from(mailPlace)
    .where(and(eq(mailPlace.folderId, folderId), isNull(mailPlace.goneAt)))
    .orderBy(desc(mailPlace.receivedAt));

/** Notes messages in a folder. The ones the app already has need no fetching, only a new look. */
export async function addPlaces(
  db: Db,
  box: Pick<Mailbox, "id">,
  folder: Folder,
  items: NewPlace[],
  { backlog, single = false }: { backlog: boolean; single?: boolean },
) {
  for (let i = 0; i < items.length; i += 500) {
    const part = items.slice(i, i + 500);
    const keys = part.map((p) => p.key);
    const have = new Set(
      (
        await db
          .select({ key: message.externalId })
          .from(message)
          .innerJoin(thread, eq(thread.id, message.threadId))
          .where(and(eq(thread.mailboxId, box.id), inArray(message.externalId, keys)))
      ).map((m) => m.key),
    );
    // Where a message can only be in one folder, being here means it left the other.
    if (single)
      await db
        .update(mailPlace)
        .set({ goneAt: new Date() })
        .where(
          and(
            eq(mailPlace.mailboxId, box.id),
            inArray(mailPlace.key, keys),
            sql`${mailPlace.folderId} <> ${folder.id}`,
            isNull(mailPlace.goneAt),
          ),
        );
    await db
      .insert(mailPlace)
      .values(
        part.map((p) => ({
          ...p,
          mailboxId: box.id,
          folderId: folder.id,
          backlog,
          fetched: have.has(p.key),
        })),
      )
      .onConflictDoUpdate({
        target: [mailPlace.folderId, mailPlace.uid],
        set: {
          key: sql`excluded.key`,
          unread: sql`excluded.unread`,
          starred: sql`excluded.starred`,
          goneAt: null,
        },
      });
  }
}

export const markGone = (db: Db, ids: number[]) =>
  ids.length
    ? db.update(mailPlace).set({ goneAt: new Date() }).where(inArray(mailPlace.id, ids))
    : undefined;

/** Mail that still has to be fetched. The inbox of the last month first, then newest first. */
export async function toFetch(
  db: Db,
  mailboxId: string,
  { backlog, limit }: { backlog: boolean; limit: number },
) {
  const next = await db
    .select({ place: mailPlace, folder: mailFolder })
    .from(mailPlace)
    .innerJoin(mailFolder, eq(mailFolder.id, mailPlace.folderId))
    .where(
      and(
        eq(mailPlace.mailboxId, mailboxId),
        eq(mailPlace.fetched, false),
        eq(mailPlace.backlog, backlog),
        isNull(mailPlace.goneAt),
      ),
    )
    .orderBy(
      sql`(${mailFolder.role} = 'inbox' and ${mailPlace.receivedAt} > now() - interval '30 days') desc`,
      desc(mailPlace.receivedAt),
    )
    .limit(limit);
  // Among these, sent mail first and then in the order it came: a report that something did not
  // arrive then finds the mail it is about.
  const mine = (row: (typeof next)[number]) => Number(row.folder.role === "sent");
  return next.sort(
    (a, b) => mine(b) - mine(a) || a.place.receivedAt.getTime() - b.place.receivedAt.getTime(),
  );
}

/**
 * What these messages are at the service, going by every place they lie in. A copy in another folder
 * must not make mail in the inbox look filed.
 */
export async function labelsOf(db: Db, mailboxId: string, keys: string[]) {
  const places = keys.length ? await placesOf(db, mailboxId, keys) : [];
  return new Map(
    keys.map((key) => [
      key,
      labelsFor(
        places.filter((p) => p.place.key === key).map((p) => ({ ...p.place, role: p.folder.role })),
        false,
      ),
    ]),
  );
}

/** One message can be known by several places. All of them are settled at once. */
export const markFetched = (db: Db, mailboxId: string, key: string) =>
  db
    .update(mailPlace)
    .set({ fetched: true })
    .where(and(eq(mailPlace.mailboxId, mailboxId), eq(mailPlace.key, key)));

/** A message that cannot be read must not hold up the ones behind it. */
export const noteFailure = (db: Db, place: Place) =>
  db
    .update(mailPlace)
    .set({ failures: place.failures + 1, fetched: place.failures >= 2 })
    .where(eq(mailPlace.id, place.id));

/** What the app would call the state of a message that lies in these places. */
export function labelsFor(
  places: { role: FolderRole; unread: boolean; starred: boolean }[],
  outgoing: boolean,
) {
  const has = (role: FolderRole) => places.some((p) => p.role === role);
  return [
    ...(has("inbox") ? ["INBOX"] : []),
    ...(outgoing || has("sent") ? ["SENT"] : []),
    // A copy that was thrown away does not count while another one is kept.
    ...(places.every((p) => p.role === "trash") ? ["TRASH"] : []),
    ...(has("junk") && !has("inbox") ? ["SPAM"] : []),
    ...(places.every((p) => p.unread) ? ["UNREAD"] : []),
    ...(places.some((p) => p.starred) ? ["STARRED"] : []),
  ];
}
const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((label) => b.includes(label));

/**
 * Brings the messages in line with where they lie now. Mail that is nowhere anymore was deleted,
 * unless it went to a folder that does not come in: then it is filed.
 */
export async function settle(
  db: Db,
  box: Mailbox,
  touched: Iterable<string>,
  {
    now = new Date(),
    whereabouts,
  }: {
    now?: Date;
    /** Asks the service whether a message still exists. Left out where that cannot be asked. */
    whereabouts?: (key: string) => Promise<"kept" | "gone">;
  } = {},
) {
  const late = await db
    .selectDistinct({ key: mailPlace.key })
    .from(mailPlace)
    .where(
      and(
        eq(mailPlace.mailboxId, box.id),
        isNotNull(mailPlace.goneAt),
        lt(mailPlace.goneAt, new Date(now.getTime() - GRACE_MINUTES * 60_000)),
      ),
    )
    .limit(500);
  const overdue = new Set(late.map((p) => p.key));
  const keys = [...new Set([...touched, ...overdue])];
  for (let i = 0; i < keys.length; i += 500) {
    const part = keys.slice(i, i + 500);
    const places = await db
      .select({ place: mailPlace, role: mailFolder.role })
      .from(mailPlace)
      .innerJoin(mailFolder, eq(mailFolder.id, mailPlace.folderId))
      .where(and(eq(mailPlace.mailboxId, box.id), inArray(mailPlace.key, part)));
    const messages = await db
      .select({
        id: message.id,
        threadId: message.threadId,
        key: message.externalId,
        labels: message.remoteLabels,
        outgoing: message.outgoing,
      })
      .from(message)
      .innerJoin(thread, eq(thread.id, message.threadId))
      .where(and(eq(thread.mailboxId, box.id), inArray(message.externalId, part)));

    const changed: { id: string; threadId: string; labels: string[] }[] = [];
    const removed: { id: string; threadId: string }[] = [];
    const done: number[] = [];
    for (const key of part) {
      const mine = places.filter((p) => p.place.key === key);
      const live = mine.filter((p) => !p.place.goneAt);
      const left = mine.filter((p) => p.place.goneAt);
      const mail = messages.find((m) => m.key === key);
      if (live.length) {
        done.push(...left.map((p) => p.place.id));
        if (!mail) continue;
        const labels = labelsFor(
          live.map((p) => ({ role: p.role, unread: p.place.unread, starred: p.place.starred })),
          mail.outgoing,
        );
        if (!same(labels, mail.labels)) changed.push({ ...mail, labels });
      } else if (overdue.has(key)) {
        done.push(...left.map((p) => p.place.id));
        if (!mail) continue;
        const thrownAway = left.some((p) => p.role === "trash" || p.role === "junk");
        const kept =
          !thrownAway &&
          (whereabouts ? (await whereabouts(key)) === "kept" : await hasUnwatched(db, box.id));
        if (!kept) removed.push(mail);
        else {
          const labels = mail.labels.filter((label) => !["INBOX", "TRASH", "SPAM"].includes(label));
          if (!same(labels, mail.labels)) changed.push({ ...mail, labels });
        }
      }
    }
    await applyLabels(db, box, changed, removed);
    if (done.length) await db.delete(mailPlace).where(inArray(mailPlace.id, done));
  }
  await db
    .delete(mailFolder)
    .where(
      and(
        eq(mailFolder.mailboxId, box.id),
        eq(mailFolder.role, "gone"),
        sql`not exists (select 1 from ${mailPlace} p where p.folder_id = ${mailFolder}.id)`,
      ),
    );
}

const hasUnwatched = async (db: Db, mailboxId: string) =>
  (await listFolders(db, mailboxId)).some((f) => !f.watched && f.role === "other");

/** Where a message lies now. */
export const placesOf = (db: Db, mailboxId: string, keys: string[]) =>
  db
    .select({ place: mailPlace, folder: mailFolder })
    .from(mailPlace)
    .innerJoin(mailFolder, eq(mailFolder.id, mailPlace.folderId))
    .where(
      and(
        eq(mailPlace.mailboxId, mailboxId),
        inArray(mailPlace.key, keys),
        isNull(mailPlace.goneAt),
      ),
    );

/** Notes a move made from here, so the next look finds nothing new. */
export async function movePlace(db: Db, place: Place, to: Folder, uid: string | null) {
  if (!uid) return void (await markGone(db, [place.id]));
  // The folder may have a copy of it already, as All Mail does.
  await db.delete(mailPlace).where(and(eq(mailPlace.folderId, to.id), eq(mailPlace.uid, uid)));
  await db.update(mailPlace).set({ folderId: to.id, uid }).where(eq(mailPlace.id, place.id));
}

export async function finishRound(db: Db, box: Mailbox) {
  const [left] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(mailPlace)
    .where(
      and(
        eq(mailPlace.mailboxId, box.id),
        eq(mailPlace.fetched, false),
        eq(mailPlace.backlog, true),
        isNull(mailPlace.goneAt),
      ),
    );
  const [have] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(thread)
    .where(eq(thread.mailboxId, box.id));
  await db
    .update(mailbox)
    .set({
      importedThreads: have?.count ?? 0,
      syncState: left?.count ? "importing" : "ready",
    })
    .where(eq(mailbox.id, box.id));
}
