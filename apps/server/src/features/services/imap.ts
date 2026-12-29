import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { FetchMessageObject, ImapFlow } from "imapflow";
import type { Db } from "../../db";
import { type FolderRole, mailbox, mailConnection, mailPlace } from "../../db/schema";
import { type ParsedMessage, parseMessage } from "../../gmail/parse";
import { saveMessages } from "../../mail/incoming";
import type { OutgoingMail } from "../../mail/providers";
import type { MailQuery } from "../../mail/query";
import { AccessEnded, type Change, type Mailbox, type MailService } from "../../mail/service";
import type { FeatureSettings } from "../settings";
import { conversationOf } from "./conversations";
import { mailError, refusedLogin } from "./errors";
import { ServiceProblem } from "./hosts";
import { type Line, type Login, lineFor } from "./lines";
import { decodeTransfer, fromImap, TEXT_BYTES, textParts } from "./mime";
import {
  addPlaces,
  type Connection,
  type Folder,
  finishRound,
  forgetNumbers,
  isMain,
  labelsOf,
  listFolders,
  livePlaces,
  markFetched,
  markGone,
  movePlace,
  type NewPlace,
  noteFailure,
  type Place,
  placesOf,
  saveFolders,
  saveState,
  settle,
  toFetch,
} from "./places";
import { deliver } from "./smtp";

const FOLDERS_EVERY = 10 * 60_000;
/** Folders beside the main ones change rarely, and there can be hundreds. */
const OTHERS_EVERY = 5 * 60_000;
const BATCH = 20;
/** With an open line, looking is only a safety net. */
const LIVE_EVERY = 300;

const roles: Record<string, FolderRole> = {
  "\\Inbox": "inbox",
  "\\Sent": "sent",
  "\\Trash": "trash",
  "\\Junk": "junk",
  "\\Drafts": "drafts",
  "\\Archive": "archive",
  "\\All": "all",
};

async function readFolders(imap: ImapFlow) {
  const list = await imap.list();
  const taken = new Set<FolderRole>();
  return (
    list
      .filter((f) => !f.flags.has("\\Noselect") && !f.flags.has("\\NonExistent"))
      // Views on mail that lies elsewhere.
      .filter((f) => f.specialUse !== "\\Flagged" && f.specialUse !== "\\Important")
      .map((f) => {
        const wanted =
          f.path.toUpperCase() === "INBOX" ? "inbox" : (roles[f.specialUse ?? ""] ?? "other");
        // Two folders can claim to be the archive. Only one can be the place to file mail in.
        const role = wanted !== "other" && taken.has(wanted) ? "other" : wanted;
        taken.add(role);
        return {
          externalId: f.path,
          name: role === "inbox" ? "Inbox" : f.path.split(f.delimiter || "/").join(" / "),
          role,
        };
      })
  );
}

const idIn = (headers: Buffer | undefined) =>
  headers
    ?.toString("latin1")
    .replace(/\r?\n[ \t]+/g, " ")
    .match(/^message-id\s*:\s*(<[^<>\s]+>)/im)?.[1] ?? null;

/** The same wherever it is moved to. Mail without an ID of its own gets one from what stays the same. */
const keyOf = (mail: FetchMessageObject) =>
  idIn(mail.headers) ??
  `none:${createHash("sha256")
    .update(`${new Date(mail.internalDate ?? 0).toISOString()} ${mail.size}`)
    .digest("hex")
    .slice(0, 40)}`;

const hidden = (flags: Set<string> | undefined) =>
  Boolean(flags?.has("\\Deleted") || flags?.has("\\Draft"));

async function describe(imap: ImapFlow, uids: number[]): Promise<NewPlace[]> {
  const found: NewPlace[] = [];
  for (let i = 0; i < uids.length; i += 500) {
    const mails = await imap.fetchAll(
      uids.slice(i, i + 500),
      { uid: true, flags: true, internalDate: true, size: true, headers: ["message-id"] },
      { uid: true },
    );
    for (const mail of mails) {
      if (hidden(mail.flags)) continue;
      found.push({
        uid: String(mail.uid),
        key: keyOf(mail),
        unread: !mail.flags?.has("\\Seen"),
        starred: Boolean(mail.flags?.has("\\Flagged")),
        receivedAt: new Date(mail.internalDate ?? Date.now()),
      });
    }
  }
  return found;
}
const find = async (imap: ImapFlow, query: Parameters<ImapFlow["search"]>[0]) =>
  ((await imap.search(query, { uid: true })) || []) as number[];

const inTheirWords = (query: MailQuery): Parameters<ImapFlow["search"]>[0] => ({
  ...(query.text && { text: query.text }),
  ...(query.from && { from: query.from }),
  ...(query.to && { to: query.to }),
  ...(query.before && { before: query.before }),
  ...(query.after && { since: query.after }),
  ...(query.unread && { seen: false }),
  ...(query.starred && { flagged: true }),
});

/** What is new, changed or gone in one folder since the last look. */
async function look(
  db: Db,
  imap: ImapFlow,
  box: Mailbox,
  folder: Folder,
  days: number,
  touched: Set<string>,
) {
  const path = folder.externalId;
  const already = imap.mailbox && imap.mailbox.path === path;
  const lock = await imap.getMailboxLock(path, { readOnly: true });
  try {
    // A folder that was open all along may have old numbers, so it is opened anew.
    if (already) await imap.mailboxOpen(path, { readOnly: true });
    const now = imap.mailbox;
    if (!now) return;
    const { state } = folder;
    const next = {
      validity: String(now.uidValidity),
      uidNext: now.uidNext,
      // Only with this can a server say what changed since a certain moment.
      modseq: now.highestModseq && !now.noModseq ? String(now.highestModseq) : null,
      messages: now.exists,
      lookedAt: new Date().toISOString(),
    };
    const isNew = !state.validity;
    const renumbered = !isNew && state.validity !== next.validity;
    const quiet =
      !isNew &&
      !renumbered &&
      next.modseq !== null &&
      next.modseq === state.modseq &&
      next.uidNext === state.uidNext &&
      next.messages === state.messages;
    if (!quiet) {
      const known = renumbered || isNew ? [] : await livePlaces(db, folder.id);
      if (renumbered) {
        for (const place of await livePlaces(db, folder.id)) touched.add(place.key);
        await forgetNumbers(db, folder.id);
      }
      let uids: number[];
      if (isNew || renumbered || !next.uidNext || !state.uidNext) {
        const since = new Date(Date.now() - days * 86_400_000);
        const have = new Set(known.map((p) => p.uid));
        uids = now.exists ? (await find(imap, { since })).filter((u) => !have.has(String(u))) : [];
      } else
        uids =
          next.uidNext > state.uidNext
            ? // The star means the last one there is, even when that is an older one.
              (await find(imap, { uid: `${state.uidNext}:*` })).filter(
                (u) => u >= (state.uidNext ?? 0),
              )
            : [];
      const fresh = await describe(imap, uids.reverse());
      await addPlaces(db, box, folder, fresh, { backlog: isNew || renumbered });
      for (const place of fresh) touched.add(place.key);
      if (known.length && now.exists) await compare(db, imap, known, state.modseq ?? null, touched);
      else if (known.length) {
        await markGone(
          db,
          known.map((p) => p.id),
        );
        for (const place of known) touched.add(place.key);
      }
    }
    await saveState(db, folder, next);
  } finally {
    lock.release();
  }
}

/** Finds out which known messages were read, starred or taken away. */
async function compare(
  db: Db,
  imap: ImapFlow,
  known: Place[],
  since: string | null,
  touched: Set<string>,
) {
  const numbers = known.map((p) => Number(p.uid)).filter(Number.isFinite);
  const range = `${Math.min(...numbers)}:*`;
  const there = new Set((await find(imap, { uid: range })).map(String));
  const byUid = new Map(known.map((p) => [p.uid, p]));
  const gone = known.filter((p) => !there.has(p.uid));
  // Without a memory for changes the server has to list them all. The newest ones have to do.
  const asked = since
    ? range
    : known.flatMap((p) => (there.has(p.uid) ? [Number(p.uid)] : [])).slice(0, 1000);
  if (typeof asked === "string" || asked.length) {
    const flags = await imap.fetchAll(
      asked,
      { uid: true, flags: true },
      { uid: true, ...(since && { changedSince: BigInt(since) }) },
    );
    for (const mail of flags) {
      const place = byUid.get(String(mail.uid));
      if (!place) continue;
      if (hidden(mail.flags)) {
        gone.push(place);
        continue;
      }
      const unread = !mail.flags?.has("\\Seen");
      const starred = Boolean(mail.flags?.has("\\Flagged"));
      if (unread === place.unread && starred === place.starred) continue;
      await db.update(mailPlace).set({ unread, starred }).where(eq(mailPlace.id, place.id));
      touched.add(place.key);
    }
  }
  await markGone(
    db,
    gone.map((p) => p.id),
  );
  for (const place of gone) touched.add(place.key);
}

/** Fetches messages of one folder, without their files. */
async function fetchMail(
  imap: ImapFlow,
  folder: Folder,
  places: Place[],
  maxBytes: number,
  labels: Map<string, string[]>,
  each: (place: Place, mail: ParsedMessage | null) => Promise<void>,
) {
  const lock = await imap.getMailboxLock(folder.externalId, { readOnly: true });
  try {
    const mails = await imap.fetchAll(
      places.map((p) => Number(p.uid)),
      { uid: true, internalDate: true, size: true, headers: true, bodyStructure: true },
      { uid: true },
    );
    for (const place of places) {
      const mail = mails.find((m) => String(m.uid) === place.uid);
      if (!mail) {
        await each(place, null);
        continue;
      }
      const parts = mail.bodyStructure ? textParts(mail.bodyStructure) : [];
      const numbers = parts.map((p) => p.part || "1");
      const bodies = new Map<string, Buffer>();
      if (numbers.length) {
        const text = await imap.fetchOne(
          place.uid,
          { uid: true, bodyParts: numbers.map((key) => ({ key, maxLength: TEXT_BYTES })) },
          { uid: true },
        );
        for (const number of numbers) {
          const body = text ? text.bodyParts?.get(number.toLowerCase()) : null;
          if (body) bodies.set(number, body);
        }
      }
      await each(
        place,
        parseMessage(
          fromImap(mail, bodies, {
            id: place.key,
            labels: labels.get(place.key) ?? [],
            files: (mail.size ?? 0) <= maxBytes,
          }),
        ),
      );
    }
  } finally {
    lock.release();
  }
}

const roleOf = (folders: Folder[], role: FolderRole) => folders.find((f) => f.role === role);

function encodingOf(node: FetchMessageObject["bodyStructure"], part: string): string | undefined {
  if (!node) return undefined;
  if ((node.part || "1") === part && !node.childNodes?.length) return node.encoding;
  for (const child of node.childNodes ?? []) {
    const found = encodingOf(child, part);
    if (found) return found;
  }
  return undefined;
}

/** A refused password can be a bad moment of the server, so it has to happen a few times. */
const REFUSALS_BEFORE_ASKING = 3;
function loginProblem(error: unknown, box: Mailbox, connection: Connection) {
  const problem = mailError(error, connection.name);
  if (refusedLogin(error) && box.syncFailures + 1 >= REFUSALS_BEFORE_ASKING)
    return new AccessEnded(problem.message);
  return problem;
}

export type ImapOptions = {
  settings: Pick<
    FeatureSettings<"services">,
    "every" | "live" | "importDays" | "maxMessageMb" | "bySubject"
  >;
  auth: Login;
};

export function imapService(
  db: Db,
  box: Mailbox,
  connection: Connection,
  { settings, auth }: ImapOptions,
): MailService {
  const servers = connection.servers;
  if (!servers) throw new ServiceProblem("The servers of this mailbox are missing. Add it again.");
  const wake = () => {
    db.update(mailbox)
      .set({ nextSyncAt: new Date() })
      .where(and(eq(mailbox.id, box.id), isNull(mailbox.syncClaimedAt)))
      .catch(() => {});
  };
  let line: Line | null = null;
  const use = async <T>(run: (imap: ImapFlow) => Promise<T>) => {
    try {
      line = await lineFor(box, servers.imap, auth, settings.live, wake);
    } catch (error) {
      throw loginProblem(error, box, connection);
    }
    const mine = line;
    mine.busy++;
    try {
      return await run(mine.imap);
    } catch (error) {
      throw mailError(error, connection.name);
    } finally {
      // The server's own echo of what was just done arrives a moment later.
      setTimeout(() => {
        if (--mine.busy || !mine.missed) return;
        mine.missed = false;
        mine.news();
      }, 1500).unref();
    }
  };
  const maxBytes = settings.maxMessageMb * 1024 * 1024;

  async function folders(imap: ImapFlow) {
    const fresh =
      connection.foldersAt && Date.now() - connection.foldersAt.getTime() < FOLDERS_EVERY;
    if (fresh) return listFolders(db, box.id);
    const found = await saveFolders(db, box.id, connection.folders, await readFolders(imap));
    connection.foldersAt = new Date();
    await db
      .update(mailConnection)
      .set({ foldersAt: connection.foldersAt })
      .where(eq(mailConnection.mailboxId, box.id));
    return found;
  }

  /** Saves what is on the list. Returns how many were left out because they are gone. */
  async function bringIn(imap: ImapFlow, backlog: boolean, limit: number) {
    const listed = await toFetch(db, box.id, { backlog, limit });
    // The same message in two folders is fetched once.
    const todo = listed.filter(
      (row, i) => listed.findIndex((r) => r.place.key === row.place.key) === i,
    );
    const labels = await labelsOf(
      db,
      box.id,
      todo.map((row) => row.place.key),
    );
    const byFolder = new Map<string, typeof todo>();
    for (const row of todo)
      byFolder.set(row.folder.id, [...(byFolder.get(row.folder.id) ?? []), row]);
    for (const rows of byFolder.values()) {
      const [first] = rows;
      if (!first) continue;
      await fetchMail(
        imap,
        first.folder,
        rows.map((r) => r.place),
        maxBytes,
        labels,
        async (place, mail) => {
          if (!mail) return void (await markGone(db, [place.id]));
          try {
            mail.externalThreadId = await conversationOf(db, box, mail, settings.bySubject);
            await saveMessages(db, box, [mail], { importing: backlog });
            await markFetched(db, box.id, place.key);
          } catch (error) {
            console.error("A message could not be saved:", error);
            await noteFailure(db, place);
          }
        },
      );
    }
    return todo;
  }

  /** Where mail goes that is marked done. Made if the service has no such folder yet. */
  async function doneFolder(imap: ImapFlow) {
    const all = await listFolders(db, box.id);
    const chosen =
      all.find((f) => connection.doneTo && f.externalId === connection.doneTo) ??
      all.find((f) => f.role === "archive") ??
      all.find((f) => f.role === "all");
    if (chosen) return chosen;
    await imap.mailboxCreate("Archive");
    const made = await saveFolders(db, box.id, connection.folders, await readFolders(imap));
    return made.find((f) => f.role === "archive") ?? made.find((f) => f.externalId === "Archive");
  }

  async function changeOnce(imap: ImapFlow, { ids, add, remove }: Change) {
    const places = await placesOf(db, box.id, ids);
    const all = await listFolders(db, box.id);
    const byFolder = <T extends { folder: Folder }>(rows: T[]) => {
      const groups = new Map<string, T[]>();
      for (const row of rows)
        groups.set(row.folder.id, [...(groups.get(row.folder.id) ?? []), row]);
      return [...groups.values()];
    };
    const flags: [string, string, "unread" | "starred", boolean][] = [
      ["UNREAD", "\\Seen", "unread", false],
      ["STARRED", "\\Flagged", "starred", true],
    ];
    for (const rows of byFolder(places)) {
      const uids = rows.map((r) => Number(r.place.uid));
      const mine = inArray(
        mailPlace.id,
        rows.map((r) => r.place.id),
      );
      for (const [label, flag, column, same] of flags) {
        const on = add.includes(label);
        if (!on && !remove.includes(label)) continue;
        const lock = await imap.getMailboxLock(rows[0]?.folder.externalId ?? "");
        try {
          // "Unread" is the absence of a flag there, "starred" is a flag.
          if (on === same) await imap.messageFlagsAdd(uids, [flag], { uid: true });
          else await imap.messageFlagsRemove(uids, [flag], { uid: true });
        } finally {
          lock.release();
        }
        await db
          .update(mailPlace)
          .set({ [column]: on })
          .where(mine);
      }
    }

    const moves = places.flatMap(({ place, folder }) => {
      let to: Folder | "done" | undefined;
      if (add.includes("TRASH")) to = folder.role === "trash" ? undefined : roleOf(all, "trash");
      else if (add.includes("SPAM"))
        to = folder.role === "junk" || folder.role === "sent" ? undefined : roleOf(all, "junk");
      else if (add.includes("INBOX"))
        // What was sent stays with the sent mail.
        to = folder.role === "inbox" || folder.role === "sent" ? undefined : roleOf(all, "inbox");
      else if (remove.includes("TRASH") || remove.includes("SPAM"))
        to = folder.role === "trash" || folder.role === "junk" ? roleOf(all, "sent") : undefined;
      else if (remove.includes("INBOX")) to = folder.role === "inbox" ? "done" : undefined;
      return to ? [{ place, folder, to }] : [];
    });
    for (const rows of byFolder(moves)) {
      const [first] = rows;
      if (!first) continue;
      const to = first.to === "done" ? await doneFolder(imap) : first.to;
      if (!to || to.id === first.folder.id) continue;
      const lock = await imap.getMailboxLock(first.folder.externalId);
      try {
        const moved = await imap.messageMove(
          rows.map((r) => Number(r.place.uid)),
          to.externalId,
          { uid: true },
        );
        if (!moved) throw new Error(`${connection.name} did not move the mail.`);
        for (const { place } of rows) {
          const uid = moved.uidMap?.get(Number(place.uid));
          await movePlace(db, place, to, uid ? String(uid) : null);
        }
        // Without the new numbers it is only found by looking. That can't wait until this folder's
        // turn comes, or the mail would count as deleted in the meantime.
        if (!moved.uidMap?.size && !isMain(to.role))
          await saveState(db, to, { ...to.state, lookedAt: undefined });
      } finally {
        lock.release();
      }
    }
  }

  const service: MailService = {
    every: settings.every,
    leaveTrash: connection.leaveTrash,
    canImport: () => true,

    pull: () =>
      use(async (imap) => {
        const touched = new Set<string>();
        for (const folder of await folders(imap)) {
          if (!folder.watched) continue;
          const looked = folder.state.lookedAt ? Date.parse(folder.state.lookedAt) : 0;
          if (!isMain(folder.role) && Date.now() - looked < OTHERS_EVERY) continue;
          try {
            const { importDays } = settings;
            const days = folder.role === "junk" ? Math.min(30, importDays) : importDays;
            await look(db, imap, box, folder, days, touched);
          } catch (error) {
            // One folder that can't be opened, such as a shared one, does not stop the others.
            if (!(error as { mailboxMissing?: boolean }).mailboxMissing && folder.role === "inbox")
              throw error;
            if (!imap.usable) throw error;
            await saveState(db, folder, { ...folder.state, lookedAt: new Date().toISOString() });
          }
        }
        await bringIn(imap, false, 100);
        await settle(db, box, touched);
        await finishRound(db, box);
        service.every = settings.every;
        if (settings.live && imap.capabilities.has("IDLE")) {
          // The line then says by itself when something arrives here.
          await imap.mailboxOpen("INBOX");
          service.every = Math.max(settings.every, LIVE_EVERY);
        }
      }),

    importNext: () =>
      use(async (imap) => {
        await bringIn(imap, true, BATCH);
        await finishRound(db, box);
      }),

    change: (_db, _box, changes) =>
      use(async (imap) => {
        for (const change of changes) await changeOnce(imap, change);
      }),

    async send(mail: OutgoingMail) {
      const { receipt, copy } = await deliver(servers.smtp, auth, mail, connection.name);
      const save =
        connection.sentCopy === "always" ||
        (connection.sentCopy === "auto" && !connection.savesSent);
      if (save)
        // It has left. A missing copy is no reason to say that it failed.
        await use(async (imap) => {
          const sent = roleOf(await folders(imap), "sent");
          if (sent) await imap.append(sent.externalId, await copy(), ["\\Seen"]);
        }).catch((error) => console.error("The copy of a sent message was not kept:", error));
      return receipt;
    },

    read: (key) =>
      use(async (imap) => {
        const [found] = await placesOf(db, box.id, [key]);
        if (!found) return null;
        let read: ParsedMessage | null = null;
        await fetchMail(imap, found.folder, [found.place], maxBytes, new Map(), async (_, mail) => {
          read = mail;
        });
        return read;
      }),

    find: (_db, _box, query, limit) =>
      use(async (imap) => {
        const watched = (await folders(imap)).filter((f) => f.watched);
        const all = watched.find((f) => f.role === "all");
        const places = all
          ? [all]
          : watched.filter((f) => ["inbox", "archive", "sent", "other"].includes(f.role));
        let fresh = 0;
        for (const folder of places.slice(0, 12)) {
          const lock = await imap.getMailboxLock(folder.externalId, { readOnly: true });
          try {
            const have = new Set((await livePlaces(db, folder.id)).map((p) => p.uid));
            const uids = (await find(imap, inTheirWords(query)))
              .filter((uid) => !have.has(String(uid)))
              .slice(-limit);
            const found = uids.length ? await describe(imap, uids.reverse()) : [];
            fresh += found.length;
            await addPlaces(db, box, folder, found, { backlog: true });
          } finally {
            lock.release();
          }
        }
        if (fresh) await bringIn(imap, true, Math.min(fresh, limit));
      }),

    file: (key, partId) =>
      use(async (imap) => {
        const [found] = await placesOf(db, box.id, [key]);
        if (!found) return null;
        const lock = await imap.getMailboxLock(found.folder.externalId, { readOnly: true });
        try {
          const mail = await imap.fetchOne(
            found.place.uid,
            { uid: true, bodyStructure: true, bodyParts: [partId] },
            { uid: true },
          );
          const body = mail ? mail.bodyParts?.get(partId.toLowerCase()) : null;
          if (!mail || !body) return null;
          return decodeTransfer(body, encodingOf(mail.bodyStructure, partId));
        } finally {
          lock.release();
        }
      }),
  };
  return service;
}
