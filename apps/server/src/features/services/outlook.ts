import { eq, inArray } from "drizzle-orm";
import PostalMime from "postal-mime";
import type { Db } from "../../db";
import { type FolderRole, mailConnection, mailPlace, type Person } from "../../db/schema";
import type { GmailMessage, GmailPart } from "../../gmail/client";
import { parseMessage } from "../../gmail/parse";
import { saveMessages } from "../../mail/incoming";
import type { OutgoingMail } from "../../mail/providers";
import type { MailQuery } from "../../mail/query";
import type { Change, Mailbox, MailService } from "../../mail/service";
import type { FeatureSettings } from "../settings";
import {
  type GraphClient,
  GraphError,
  type GraphFile,
  type GraphMail,
  type GraphPerson,
} from "./graph";
import { ServiceProblem } from "./hosts";
import { asHeader, b64 } from "./mime";
import {
  addPlaces,
  type Connection,
  type Folder,
  finishRound,
  isMain,
  labelsOf,
  listFolders,
  livePlaces,
  markFetched,
  markGone,
  movePlace,
  noteFailure,
  placesOf,
  saveFolders,
  saveState,
  settle,
  toFetch,
} from "./places";

const FOLDERS_EVERY = 10 * 60_000;
const OTHERS_EVERY = 5 * 60_000;
const BATCH = 24;
/** Places Outlook makes for itself. */
const INTERNAL = /^(outbox|conversation history|sync issues|rss (feeds|subscriptions)|scheduled)$/i;

const gone = (error: unknown) => error instanceof GraphError && error.status === 404;
/** The bookmark is too old, or Outlook wants us to start over for another reason. */
const startOver = (error: unknown) =>
  error instanceof GraphError &&
  (error.status === 410 || /syncState|resync/i.test(`${error.code} ${error.message}`));

async function inTurns<T>(items: T[], run: (item: T) => Promise<void>, together = 3) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(together, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
    }),
  );
}

async function readFolders(client: GraphClient) {
  const names = ["inbox", "sentitems", "deleteditems", "junkemail", "drafts", "archive"] as const;
  const kinds: FolderRole[] = ["inbox", "sent", "trash", "junk", "drafts", "archive"];
  const ids = await Promise.all(names.map((name) => client.known(name)));
  const found: { externalId: string; name: string; role: FolderRole }[] = [];
  const visit = async (parent: string | undefined, path: string, under: FolderRole) => {
    for (const folder of await client.folders(parent)) {
      const at = ids.indexOf(folder.id);
      const own = at < 0 ? undefined : kinds[at];
      if (folder.isHidden || (!parent && !own && INTERNAL.test(folder.displayName))) continue;
      const name = path ? `${path} / ${folder.displayName}` : folder.displayName;
      // A folder inside the trash or the junk folder is no better than those.
      const role = own ?? (under === "trash" || under === "junk" ? "skip" : "other");
      found.push({ externalId: folder.id, name, role });
      if (folder.childFolderCount) await visit(folder.id, name, role === "other" ? "other" : role);
    }
  };
  await visit(undefined, "", "other");
  return found;
}

const people = (list: GraphPerson[] | undefined) =>
  (list ?? []).flatMap(({ emailAddress: e }): Person[] =>
    e?.address ? [{ name: e.name && e.name !== e.address ? e.name : "", address: e.address }] : [],
  );
const line = (name: string, value: string | undefined) => (value ? [{ name, value }] : []);

/** Puts a message the way Graph gives it into the shape that the reader knows. */
export function fromGraph(
  mail: GraphMail,
  files: GraphFile[],
  labels: string[],
  { withFiles = true, report = [] as GmailPart[], about = null as string | null } = {},
): GmailMessage {
  const from = people(mail.from ? [mail.from] : mail.sender ? [mail.sender] : [])[0];
  const type = mail.body?.contentType === "text" ? "text/plain" : "text/html";
  // The people and the subject are better in Graph's own fields, already decoded.
  const own =
    /^(from|to|cc|bcc|subject|message-id|date|content-(id|disposition|transfer-encoding))$/i;
  const headers = (mail.internetMessageHeaders ?? []).filter((h) => !own.test(h.name));
  return {
    id: mail.id,
    threadId: mail.conversationId ?? mail.id,
    labelIds: labels,
    internalDate: String(
      Date.parse(mail.receivedDateTime ?? mail.sentDateTime ?? "") || Date.now(),
    ),
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        ...line("From", from && asHeader(from)),
        ...line("To", people(mail.toRecipients).map(asHeader).join(", ")),
        ...line("Cc", people(mail.ccRecipients).map(asHeader).join(", ")),
        ...line("Subject", mail.subject),
        ...line("Message-ID", mail.internetMessageId),
        ...line("References", about ?? undefined),
        ...headers,
      ],
      parts: [
        { mimeType: type, body: { data: b64(mail.body?.content ?? "") } },
        ...report,
        ...files.map((file) => ({
          // A link to a file in the cloud has no bytes here.
          partId:
            withFiles && !/referenceAttachment/i.test(file["@odata.type"] ?? "")
              ? file.id
              : undefined,
          mimeType: file.contentType ?? "application/octet-stream",
          filename: file.name || "Attachment",
          headers: [
            ...line("Content-ID", file.contentId ? `<${file.contentId}>` : undefined),
            ...line("Content-Disposition", file.isInline ? "inline" : "attachment"),
          ],
          body: { attachmentId: file.id, size: file.size ?? 0 },
        })),
      ],
    },
  };
}

const isReport = (mail: GraphMail) =>
  mail.internetMessageHeaders?.some(
    (h) => /^content-type$/i.test(h.name) && /report-type="?delivery-status/i.test(h.value),
  ) ?? false;

const onlyDay = (date: Date) => date.toISOString().slice(0, 10);
/** The way Outlook wants to be asked. */
function inTheirWords(query: MailQuery) {
  return [
    query.text,
    query.from && `from:${query.from}`,
    query.to && `to:${query.to}`,
    query.before && `received<${onlyDay(query.before)}`,
    query.after && `received>=${onlyDay(query.after)}`,
    query.hasAttachment && "hasattachment:true",
    query.unread && "isread:false",
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
}

export function outlookService(
  db: Db,
  box: Mailbox,
  connection: Connection,
  client: GraphClient,
  settings: Pick<FeatureSettings<"services">, "every" | "importDays" | "maxMessageMb">,
): MailService {
  const maxBytes = settings.maxMessageMb * 1024 * 1024;

  async function folders() {
    const fresh =
      connection.foldersAt && Date.now() - connection.foldersAt.getTime() < FOLDERS_EVERY;
    if (fresh) return listFolders(db, box.id);
    const found = await saveFolders(db, box.id, connection.folders, await readFolders(client));
    connection.foldersAt = new Date();
    await db
      .update(mailConnection)
      .set({ foldersAt: connection.foldersAt })
      .where(eq(mailConnection.mailboxId, box.id));
    return found;
  }

  /** Follows the changes of one folder to the end and notes them. */
  async function look(
    folder: Folder,
    touched: Set<string>,
    link: string | undefined,
  ): Promise<void> {
    const days = folder.role === "junk" ? Math.min(30, settings.importDays) : settings.importDays;
    const since = new Date(Date.now() - days * 86_400_000);
    const complete = !link;
    const seen = new Set<string>();
    let next = link;
    try {
      for (;;) {
        const page = await client.changes(folder.externalId, since, next);
        const known = page.value.length
          ? new Map(
              (
                await db
                  .select()
                  .from(mailPlace)
                  .where(
                    inArray(
                      mailPlace.key,
                      page.value.map((m) => m.id),
                    ),
                  )
              )
                .filter((p) => p.folderId === folder.id)
                .map((p) => [p.key, p]),
            )
          : new Map();
        const here = page.value.filter((m) => !m["@removed"] && !m.isDraft);
        const left = page.value.filter((m) => m["@removed"]);
        await addPlaces(
          db,
          box,
          folder,
          here.map((m) => {
            // Only what changed is sure to be in the answer.
            const before = known.get(m.id);
            return {
              uid: m.id,
              key: m.id,
              unread: m.isRead === undefined ? (before?.unread ?? false) : !m.isRead,
              starred:
                m.flag === undefined ? (before?.starred ?? false) : m.flag.flagStatus === "flagged",
              receivedAt: m.receivedDateTime
                ? new Date(m.receivedDateTime)
                : (before?.receivedAt ?? new Date()),
            };
          }),
          { backlog: complete, single: true },
        );
        await markGone(
          db,
          left.flatMap((m) => known.get(m.id)?.id ?? []),
        );
        for (const m of page.value) {
          touched.add(m.id);
          if (!m["@removed"]) seen.add(m.id);
        }
        const done = page["@odata.deltaLink"];
        if (done) {
          await saveState(db, folder, { delta: done, lookedAt: new Date().toISOString() });
          break;
        }
        next = page["@odata.nextLink"];
        if (!next) break;
      }
    } catch (error) {
      if (complete || !startOver(error)) throw error;
      // Outlook has forgotten where we were. Look at everything again and compare.
      return look(folder, touched, undefined);
    }
    if (!complete) return;
    const lost = (await livePlaces(db, folder.id)).filter(
      (p) => !seen.has(p.uid) && p.receivedAt > since,
    );
    await markGone(
      db,
      lost.map((p) => p.id),
    );
    for (const place of lost) touched.add(place.key);
  }

  async function readMail(id: string, labels: string[]) {
    const mail = await client.message(id);
    if (mail.isDraft) return null;
    const inline = /\bcid:/i.test(mail.body?.content ?? "");
    const files = mail.hasAttachments || inline ? await client.files(id) : [];
    const size = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
    let report: GmailPart[] = [];
    let about: string | null = null;
    if (isReport(mail)) {
      // The part for machines is only in the message as it travelled.
      const { attachments } = await PostalMime.parse(await client.raw(id));
      const bytes = (content: string | ArrayBuffer | Uint8Array) =>
        typeof content === "string" ? content : Buffer.from(content as ArrayBuffer);
      report = attachments
        .filter((a) => a.mimeType === "message/delivery-status")
        .map((a) => ({
          mimeType: "message/delivery-status",
          body: { data: b64(bytes(a.content)) },
        }));
      about =
        attachments
          .filter((a) => /^(message\/rfc822|text\/rfc822-headers)$/.test(a.mimeType))
          .map(
            (a) =>
              bytes(a.content)
                .toString()
                .match(/^message-id\s*:\s*(<[^<>\s]+>)/im)?.[1],
          )
          .find(Boolean) ?? null;
    }
    return parseMessage(
      fromGraph(mail, files, labels, { withFiles: size <= maxBytes, report, about }),
    );
  }

  async function bringIn(backlog: boolean, limit: number) {
    const todo = await toFetch(db, box.id, { backlog, limit });
    const labels = await labelsOf(
      db,
      box.id,
      todo.map((row) => row.place.key),
    );
    const bring = async ({ place }: (typeof todo)[number]) => {
      try {
        const mail = await readMail(place.key, labels.get(place.key) ?? []);
        if (mail) await saveMessages(db, box, [mail], { importing: backlog });
        await markFetched(db, box.id, place.key);
      } catch (error) {
        if (gone(error)) return void (await markGone(db, [place.id]));
        if (!(error instanceof GraphError) || error.status !== 400) throw error;
        console.error("A message could not be fetched from Outlook:", error.message);
        await noteFailure(db, place);
      }
    };
    await inTurns(
      todo.filter((row) => row.folder.role === "sent"),
      bring,
    );
    await inTurns(
      todo.filter((row) => row.folder.role !== "sent"),
      bring,
    );
  }

  async function doneFolder() {
    const all = await listFolders(db, box.id);
    const chosen =
      all.find((f) => connection.doneTo && f.externalId === connection.doneTo) ??
      all.find((f) => f.role === "archive") ??
      all.find((f) => f.name.toLowerCase() === "archive");
    if (chosen) return chosen;
    const made = await client.createFolder("Archive");
    const [saved] = (
      await saveFolders(db, box.id, connection.folders, [
        ...all,
        { externalId: made.id, name: made.displayName, role: "archive" },
      ])
    ).filter((f) => f.externalId === made.id);
    return saved;
  }

  async function changeOnce({ ids, add, remove }: Change) {
    const all = await listFolders(db, box.id);
    const roleOf = (role: FolderRole) => all.find((f) => f.role === role);
    const patch = {
      ...(add.includes("UNREAD") && { isRead: false }),
      ...(remove.includes("UNREAD") && { isRead: true }),
      ...(add.includes("STARRED") && { flag: { flagStatus: "flagged" } }),
      ...(remove.includes("STARRED") && { flag: { flagStatus: "notFlagged" } }),
    };
    const places = await placesOf(db, box.id, ids);
    await inTurns(places, async ({ place, folder }) => {
      try {
        if (Object.keys(patch).length) {
          await client.update(place.key, patch);
          await db
            .update(mailPlace)
            .set({
              ...(patch.isRead !== undefined && { unread: !patch.isRead }),
              ...(patch.flag && { starred: add.includes("STARRED") }),
            })
            .where(eq(mailPlace.id, place.id));
        }
        let to: Folder | undefined;
        if (add.includes("TRASH")) to = folder.role === "trash" ? undefined : roleOf("trash");
        else if (add.includes("SPAM"))
          to = folder.role === "junk" || folder.role === "sent" ? undefined : roleOf("junk");
        else if (add.includes("INBOX"))
          to = folder.role === "inbox" || folder.role === "sent" ? undefined : roleOf("inbox");
        else if (remove.includes("TRASH") || remove.includes("SPAM"))
          to = folder.role === "trash" || folder.role === "junk" ? roleOf("sent") : undefined;
        else if (remove.includes("INBOX") && folder.role === "inbox") to = await doneFolder();
        if (!to || to.id === folder.id) return;
        await client.move(place.key, to.externalId);
        await movePlace(db, place, to, place.key);
      } catch (error) {
        // The mail no longer exists there. The next look will explain what happened to it.
        if (!gone(error)) throw error;
      }
    });
  }

  return {
    every: settings.every,
    leaveTrash: connection.leaveTrash,
    canImport: () => client.slowUntil < Date.now(),

    async pull() {
      const touched = new Set<string>();
      for (const folder of await folders()) {
        if (!folder.watched) continue;
        const looked = folder.state.lookedAt ? Date.parse(folder.state.lookedAt) : 0;
        if (!isMain(folder.role) && Date.now() - looked < OTHERS_EVERY) continue;
        try {
          await look(folder, touched, folder.state.delta);
        } catch (error) {
          // The folder was removed since the list was made.
          if (!gone(error)) throw error;
        }
      }
      await bringIn(false, 100);
      await settle(db, box, touched, {
        whereabouts: async (key) => {
          try {
            await client.message(key, "id");
            return "kept";
          } catch (error) {
            if (gone(error)) return "gone";
            throw error;
          }
        },
      });
      await finishRound(db, box);
    },

    async importNext() {
      await bringIn(true, BATCH);
      await finishRound(db, box);
    },

    async change(_db, _box, changes) {
      for (const change of changes) await changeOnce(change);
    },

    async send({ reply, files = [], ...mail }: OutgoingMail) {
      const to = (list: Person[]) =>
        list.map(({ name, address }) => ({
          emailAddress: { address, ...(name && { name }) },
        }));
      const content = {
        subject: mail.subject,
        body: { contentType: "html", content: mail.html },
        toRecipients: to(mail.to),
        ccRecipients: to(mail.cc),
        bccRecipients: to(mail.bcc),
      };
      // An answer starts from the message it answers. When that is gone, it is a new message.
      const answer = reply?.externalId
        ? await client.reply(reply.externalId).catch((error) => {
            if (gone(error)) return null;
            throw error;
          })
        : null;
      const draft = answer ?? (await client.draft(content));
      try {
        if (answer) await client.update(draft.id, content);
        for (const file of files) await client.attach(draft.id, file);
        // Outlook takes no calendar part of its own, and reads one that is attached.
        if (mail.calendar)
          await client.attach(draft.id, {
            name: mail.calendar.method === "REQUEST" ? "invite.ics" : "answer.ics",
            mimeType: `text/calendar; method=${mail.calendar.method}; charset=utf-8`,
            data: Buffer.from(mail.calendar.ics),
          });
      } catch (error) {
        // Nothing has left yet, so nothing half-finished stays behind in Outlook's drafts.
        await client.remove(draft.id).catch(() => {});
        throw inWords(error);
      }
      await client.send(draft.id).catch((error) => {
        throw inWords(error);
      });
      return {
        messageId: draft.id,
        rfcId: draft.internetMessageId ?? null,
        threadId: draft.conversationId ?? draft.id,
        labels: ["SENT"],
      };
    },

    async read(messageId) {
      try {
        return await readMail(messageId, []);
      } catch (error) {
        if (gone(error)) return null;
        throw error;
      }
    },

    async find(_db, _box, query, limit) {
      const words = inTheirWords(query);
      if (!words) return;
      const found = await client.search(words, limit);
      const all = await folders();
      let fresh = 0;
      for (const folder of all) {
        if (!folder.watched || folder.role === "junk" || folder.role === "trash") continue;
        const here = found.filter((m) => m.parentFolderId === folder.externalId && !m.isDraft);
        if (!here.length) continue;
        fresh += here.length;
        await addPlaces(
          db,
          box,
          folder,
          here.map((m) => ({
            uid: m.id,
            key: m.id,
            unread: m.isRead === false,
            starred: m.flag?.flagStatus === "flagged",
            receivedAt: new Date(m.receivedDateTime ?? Date.now()),
          })),
          { backlog: true, single: true },
        );
      }
      if (fresh) await bringIn(true, fresh);
    },

    async file(messageId, partId) {
      try {
        return await client.file(messageId, partId);
      } catch (error) {
        if (gone(error)) return null;
        throw error;
      }
    },
  };
}

function inWords(error: unknown) {
  if (!(error instanceof GraphError)) return error;
  if (/ErrorSendAsDenied|SendAs/i.test(error.code))
    return new ServiceProblem("Outlook does not allow sending from this address.");
  if (/MessageSizeExceeded|TooLarge|RequestEntity/i.test(error.code) || error.status === 413)
    return new ServiceProblem("This message is too large for Outlook.");
  if (/quota|limit|SubmissionQuota/i.test(error.code))
    return new ServiceProblem("Outlook's limit for sending is reached for today.");
  if (/InvalidRecipients/i.test(error.code))
    return new ServiceProblem("Outlook does not accept one of the addresses.");
  if (/suspended|blocked/i.test(`${error.code} ${error.message}`))
    return new ServiceProblem(
      "Microsoft has paused sending for this account. Sign in at outlook.com to see why.",
    );
  return error;
}
