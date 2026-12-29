import { and, asc, desc, eq, inArray, isNull, lt, lte, ne, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import { attachment, calendarMail, mailbox, message, thread } from "../db/schema";
import type { ParsedMessage } from "../gmail/parse";
import { arrived } from "./arrive";
import { lookBack } from "./autopilot-rules";
import { toSnippet } from "./html";
import { sortByRules } from "./rules";
import { judgeSender } from "./senders";
import { AccessEnded, type Change, type Mailbox, type MailService } from "./service";

/*
 * Mail that comes in from a mail service, whichever one it is, and changes that go back to it.
 */

type Thread = typeof thread.$inferSelect;
type Message = typeof message.$inferSelect;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const IGNORED = ["DRAFT", "CHAT"];
const ignored = (labels: string[]) => labels.some((label) => IGNORED.includes(label));

/** Sending and syncing both write to a mailbox. One at a time, so a sent message is saved once. */
export const lockMailbox = (tx: Tx, mailboxId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${mailboxId}))`);

/*
 * Three things exist only here and move nothing at the mail service: waiting for an answer, mail from
 * someone new that waits to be let in, and mail that was marked done while the mailbox keeps such mail
 * in the inbox. All leave it as it is there. The one exception is mail taken out of the trash or spam,
 * which has to go somewhere, so it goes to the inbox.
 */

/** The status a conversation should have at the mail service. pushChanges makes it so when it differs. */
export function statusThere({
  status,
  remoteStatus,
  lane,
  toArchive,
}: Pick<Thread, "status" | "remoteStatus" | "lane" | "toArchive">) {
  // Tidying up the spam folder here says nothing about whether it is spam.
  if (status === "done" && remoteStatus === "spam") return "spam";
  const onlyHere =
    status === "held" ||
    (status === "inbox" && lane === "waiting") ||
    (status === "done" && !toArchive);
  if (!onlyHere || !remoteStatus) return status;
  return remoteStatus === "trash" || remoteStatus === "spam" ? "inbox" : remoteStatus;
}
/** The same in SQL, for finding what still has to be sent. */
const wantedThere = sql`case
  when ${thread.status} = 'done' and ${thread.remoteStatus} = 'spam' then 'spam'
  when ${thread.status} = 'held' or (${thread.status} = 'inbox' and ${thread.lane} = 'waiting')
    or (${thread.status} = 'done' and not ${thread.toArchive})
  then case when ${thread.remoteStatus} in ('trash', 'spam') then 'inbox' else ${thread.remoteStatus} end
  else ${thread.status} end`;

/** What the labels of its messages say about a whole conversation. */
export function stateFromLabels(messages: string[][]) {
  const kept = messages.filter((labels) => !labels.includes("TRASH") && !labels.includes("SPAM"));
  const some = (label: string) => kept.some((labels) => labels.includes(label));
  return {
    status: !kept.length
      ? messages.some((labels) => labels.includes("SPAM"))
        ? ("spam" as const)
        : ("trash" as const)
      : some("INBOX")
        ? ("inbox" as const)
        : ("done" as const),
    unread: some("UNREAD"),
    starred: some("STARRED"),
  };
}

function sortLatest(latest: Message, box: Mailbox) {
  const has = (label: string) => latest.remoteLabels.includes(label);
  if (!latest.outgoing) {
    if (has("CATEGORY_PROMOTIONS") || has("CATEGORY_SOCIAL") || has("CATEGORY_FORUMS"))
      return { lane: "rest" as const, ask: null };
    if (has("CATEGORY_UPDATES") && !latest.unsubscribeUrl)
      return { lane: "read" as const, ask: null };
  }
  return sortByRules({ ...latest, myAddress: box.address });
}

/**
 * Works a conversation out again from its messages. Changes made at the mail service win for what
 * changed there. Everything else keeps what the person did here.
 */
async function refreshThread(
  tx: Tx,
  box: Mailbox,
  before: Thread,
  { added, importing, now }: { added: boolean; importing: boolean; now: Date },
) {
  const messages = await tx
    .select()
    .from(message)
    .where(eq(message.threadId, before.id))
    .orderBy(asc(message.sentAt), asc(message.id));
  // The answer that someone is away changes nothing about what is still open.
  const latest = messages.findLast((m) => !m.away) ?? messages.at(-1);
  if (!latest) {
    await tx.delete(thread).where(eq(thread.id, before.id));
    return null;
  }
  const isNew = before.remoteStatus === null;
  const remote = stateFromLabels(messages.map((m) => m.remoteLabels));
  const files = await tx
    .select({ id: attachment.id })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .where(and(eq(message.threadId, before.id), isNull(attachment.contentId)))
    .limit(1);
  const others = [...messages]
    .reverse()
    .flatMap((m) => (m.outgoing ? [...m.to, ...m.cc] : [m.from]))
    .filter((p) => p.address.toLowerCase() !== box.address.toLowerCase());

  const newInbound = added && !latest.outgoing;
  const recent = latest.sentAt > lookBack(now);
  const sorted = added ? sortLatest(latest, box) : null;
  const lane = sorted?.lane ?? before.lane;

  // Compared with what the service said before, and not with the status here. Mail that is done here
  // and still in the inbox there therefore stays done, until someone writes or moves it there.
  let status: Thread["status"] = before.status;
  if (isNew || newInbound || remote.status !== before.remoteStatus) status = remote.status;
  if (newInbound && status === "inbox" && !importing)
    status = (await judgeSender(tx, box, before.id, latest)) ?? status;
  // Waiting is this app's own idea. Sent mail is not in the inbox there, and it should still wait here.
  const thrownAway = [remote.status, status].some((s) => s === "trash" || s === "spam");
  if (lane === "waiting" && !thrownAway) {
    if (added) status = recent ? "inbox" : remote.status;
    else if (before.status === "inbox") status = "inbox";
  }

  await tx
    .update(thread)
    .set({
      subject: messages[0]?.subject ?? before.subject,
      snippet: toSnippet(latest.text),
      people: [...new Map(others.map((p) => [p.address.toLowerCase(), p])).values()].slice(0, 30),
      messageCount: messages.length,
      lastMessageAt: latest.sentAt,
      hasAttachments: files.length > 0,
      hasOutgoing: messages.some((m) => m.outgoing),
      status,
      unread:
        isNew || newInbound || remote.unread !== before.remoteUnread
          ? remote.unread
          : before.unread,
      starred: isNew || remote.starred !== before.remoteStarred ? remote.starred : before.starred,
      remoteStatus: remote.status,
      remoteUnread: remote.unread,
      remoteStarred: remote.starred,
      ...(sorted && {
        ...sorted,
        sortedBy: "rules" as const,
        dueAt: null,
        summary: null,
        choices: [],
        notice: null,
        noticeUntil: null,
        noticeState: null,
        ...(newInbound && { snoozedUntil: null }),
        // Autopilot reads what is open now, not years of filed mail. Old mail only when it seems
        // to want something.
        preparedAt:
          status === "spam" ||
          (importing && !(status === "inbox" && (recent || lane === "reply" || lane === "waiting")))
            ? now
            : null,
        prepareClaimedAt: null,
        prepareAttempts: 0,
      }),
    })
    .where(eq(thread.id, before.id));
  return { id: before.id, newInbound, from: latest.from.address };
}

/**
 * Notes on the sent mail who did not get it. Gmail puts the report in the same conversation. Other
 * servers name the original in the headers. Returns the address to tell the person about.
 */
async function noteReport(tx: Tx, box: Mailbox, threadId: string, mail: ParsedMessage) {
  let told: { address: string; reason: string } | null = null;
  for (const { address, state, reason } of mail.report) {
    const ids = mail.references?.split(" ") ?? [];
    const [sent] = await tx
      .select({ id: message.id, delivery: message.delivery })
      .from(message)
      .innerJoin(thread, eq(thread.id, message.threadId))
      .where(
        and(
          eq(thread.mailboxId, box.id),
          eq(message.outgoing, true),
          lte(message.sentAt, mail.sentAt),
          or(eq(message.threadId, threadId), ids.length ? inArray(message.rfcId, ids) : undefined),
          // Blind copies are not in the message, so anyone in the same conversation is believed.
          or(
            eq(message.threadId, threadId),
            sql`lower((${message.to} || ${message.cc})::text) like ${`%"${address.replace(/[%_\\]/g, "\\$&")}"%`}`,
          ),
        ),
      )
      .orderBy(desc(message.sentAt))
      .limit(1);
    if (!sent) continue;
    const others = sent.delivery.filter((d) => d.address !== address);
    const before = sent.delivery.find((d) => d.address === address);
    // A late "still trying" does not undo a failure.
    if (before?.state === "failed" && state === "delayed") continue;
    await tx
      .update(message)
      .set({ delivery: [...others, { address, state, reason, at: mail.sentAt.toISOString() }] })
      .where(eq(message.id, sent.id));
    if (state === "failed") told ??= { address, reason };
  }
  return told;
}

/** Saves messages of one conversation. Safe to repeat: known messages only get their labels updated. */
export async function saveMessages(
  db: Db,
  box: Mailbox,
  parsed: ParsedMessage[],
  { importing = false, now = new Date() } = {},
) {
  const usable = parsed.filter((m) => !ignored(m.labels));
  const first = usable[0];
  if (!first) return null;
  const saved = await db.transaction(async (tx) => {
    await lockMailbox(tx, box.id);
    const where = and(eq(thread.mailboxId, box.id), eq(thread.externalId, first.externalThreadId));
    let [row] = await tx.select().from(thread).where(where);
    row ??= (
      await tx
        .insert(thread)
        .values({
          mailboxId: box.id,
          externalId: first.externalThreadId,
          subject: first.subject,
          people: [],
          lane: "read",
          lastMessageAt: first.sentAt,
        })
        .returning()
    )[0];
    if (!row) throw new Error("The conversation was not saved.");

    let added = false;
    let failure: Awaited<ReturnType<typeof noteReport>> = null;
    for (const mail of usable) {
      const [known] = await tx
        .update(message)
        .set({ remoteLabels: mail.labels })
        .where(and(eq(message.threadId, row.id), eq(message.externalId, mail.externalId)))
        .returning({ id: message.id });
      if (known) {
        // Reports that came in before this app could read them. Old news, so nobody is told.
        if (mail.report.length) await noteReport(tx, box, row.id, mail);
        continue;
      }
      added ||= !(mail.away && mail.labels.includes("SENT"));
      const [created] = await tx
        .insert(message)
        .values({
          threadId: row.id,
          externalId: mail.externalId,
          subject: mail.subject,
          from: mail.from,
          to: mail.to,
          cc: mail.cc,
          sentAt: mail.sentAt,
          outgoing:
            mail.labels.includes("SENT") ||
            mail.from.address.toLowerCase() === box.address.toLowerCase(),
          html: mail.html,
          text: mail.text,
          unsubscribeUrl: mail.unsubscribeUrl,
          unsubscribe: mail.unsubscribe,
          automated: mail.automated,
          away: mail.away && mail.labels.includes("SENT"),
          rfcId: mail.rfcId,
          references: mail.references,
          remoteLabels: mail.labels,
        })
        .returning({ id: message.id });
      if (created && mail.files.length)
        await tx
          .insert(attachment)
          .values(mail.files.map((file) => ({ ...file, messageId: created.id })));
      if (created && mail.calendar)
        await tx.insert(calendarMail).values({ messageId: created.id, ics: mail.calendar });
      if (mail.report.length) failure = (await noteReport(tx, box, row.id, mail)) ?? failure;
    }
    const refreshed = await refreshThread(tx, box, row, { added, importing, now });
    // This needs no reading by a model, and it has to be seen.
    if (refreshed && failure && !importing)
      await tx
        .update(thread)
        .set({
          lane: "read",
          ask: null,
          notice: `Not delivered to ${failure.address}: ${failure.reason.charAt(0).toLowerCase()}${failure.reason.slice(1)}`,
          noticeUntil: null,
          noticeState: "new",
          summary: `Your email did not reach ${failure.address}. ${failure.reason}.`,
          sortedBy: "model",
          preparedAt: now,
        })
        .where(eq(thread.id, row.id));
    return refreshed;
  });
  if (saved?.newInbound && !importing) await arrived(db, saved.id, saved.from);
  return saved?.id ?? null;
}

/** Labels that changed there, and messages that are gone. Needs no further requests. */
export async function applyLabels(
  db: Db,
  box: Mailbox,
  changed: { id: string; threadId: string; labels: string[] }[],
  removed: { id: string; threadId: string }[],
) {
  const affected = new Set([...changed, ...removed].map((m) => m.threadId));
  if (!affected.size) return;
  await db.transaction(async (tx) => {
    await lockMailbox(tx, box.id);
    for (const { id, labels } of changed)
      await tx.update(message).set({ remoteLabels: labels }).where(eq(message.id, id));
    for (const { id } of removed) await tx.delete(message).where(eq(message.id, id));
    const rows = await tx
      .select()
      .from(thread)
      .where(inArray(thread.id, [...affected]));
    for (const row of rows)
      await refreshThread(tx, box, row, { added: false, importing: false, now: new Date() });
  });
}

/** Conversations that were changed here and not yet there. */
export const waitingToGo = (leaveTrash = false) =>
  and(
    sql`${thread.remoteStatus} is not null`,
    or(
      leaveTrash
        ? and(ne(thread.status, "trash"), sql`${wantedThere} <> ${thread.remoteStatus}`)
        : sql`${wantedThere} <> ${thread.remoteStatus}`,
      ne(thread.unread, thread.remoteUnread),
      ne(thread.starred, thread.remoteStarred),
    ),
  );

/** Sends changes made here to the mail service: done, trash, read and star. */
export async function pushChanges(
  db: Db,
  service: Pick<MailService, "change" | "leaveTrash">,
  box: Mailbox,
) {
  const waiting = await db
    .select()
    .from(thread)
    .where(and(eq(thread.mailboxId, box.id), waitingToGo(service.leaveTrash)))
    .limit(20);
  for (const row of waiting) {
    const messages = await db
      .select({
        id: message.id,
        externalId: message.externalId,
        labels: message.remoteLabels,
        outgoing: message.outgoing,
      })
      .from(message)
      .where(and(eq(message.threadId, row.id), sql`${message.externalId} is not null`))
      .orderBy(asc(message.sentAt));
    const wanted = {
      status:
        service.leaveTrash && row.status === "trash" && row.remoteStatus
          ? row.remoteStatus
          : statusThere(row),
      unread: row.unread,
      starred: row.starred,
    };
    const latest = messages.at(-1);
    const latestInbound = messages.findLast((m) => !m.outgoing) ?? latest;

    // Only messages we have seen are changed, never "the thread". A message that arrived
    // a moment ago therefore stays in the inbox instead of being filed unseen.
    for (const m of messages) {
      const labels = new Set(m.labels);
      const set = (label: string, on: boolean) => (on ? labels.add(label) : labels.delete(label));
      if (wanted.status !== row.remoteStatus) {
        set("TRASH", wanted.status === "trash");
        set("SPAM", wanted.status === "spam");
        set("INBOX", wanted.status === "inbox" && (!m.outgoing || messages.length === 1));
      }
      if (wanted.unread !== row.remoteUnread) set("UNREAD", wanted.unread && m === latestInbound);
      if (wanted.starred !== row.remoteStarred) set("STARRED", wanted.starred && m === latest);
      m.labels = [...labels];
    }
    // Everything was sent by the user, so there is no inbound message to put back.
    if (wanted.status === "inbox" && latest && !messages.some((m) => m.labels.includes("INBOX")))
      latest.labels.push("INBOX");

    const groups = new Map<string, Change>();
    const original = new Map(
      (
        await db
          .select({ id: message.id, labels: message.remoteLabels })
          .from(message)
          .where(eq(message.threadId, row.id))
      ).map((m) => [m.id, m.labels]),
    );
    for (const m of messages) {
      const had = original.get(m.id) ?? [];
      const add = m.labels.filter((l) => !had.includes(l));
      const remove = had.filter((l) => !m.labels.includes(l));
      if (!add.length && !remove.length) continue;
      const key = `${add}|${remove}`;
      const group = groups.get(key) ?? { ids: [], add, remove };
      group.ids.push(m.externalId as string);
      groups.set(key, group);
    }
    if (groups.size) await service.change(db, box, [...groups.values()]);
    await db.transaction(async (tx) => {
      await lockMailbox(tx, box.id);
      for (const m of messages)
        await tx.update(message).set({ remoteLabels: m.labels }).where(eq(message.id, m.id));
      await tx
        .update(thread)
        .set({
          remoteStatus: wanted.status,
          remoteUnread: wanted.unread,
          remoteStarred: wanted.starred,
          ...(wanted.status !== row.remoteStatus && { toArchive: false }),
        })
        .where(eq(thread.id, row.id));
    });
  }
  return waiting.length;
}

const CLAIM_MINUTES = 5;
const LONGEST_REST = 900;

/**
 * Syncs the mailbox that has waited longest, for the services that are asked for. Returns the
 * mailbox, or null when none is due. `soon` is what makes a mailbox due before its time.
 */
export async function syncDue(
  db: Db,
  {
    providers,
    connect,
    only,
    soon,
    now = new Date(),
    settled,
  }: {
    providers: Mailbox["provider"][];
    connect: (box: Mailbox) => MailService | Promise<MailService>;
    only?: SQL;
    soon?: SQL;
    now?: Date;
    /** Told how each look went. */
    settled?: (box: Mailbox, error: unknown) => Promise<void>;
  },
): Promise<Mailbox | null> {
  const due = db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(
      and(
        inArray(mailbox.provider, providers),
        only,
        ne(mailbox.syncState, "reconnect"),
        or(isNull(mailbox.nextSyncAt), lte(mailbox.nextSyncAt, now), soon),
        or(
          isNull(mailbox.syncClaimedAt),
          lt(mailbox.syncClaimedAt, new Date(now.getTime() - CLAIM_MINUTES * 60_000)),
        ),
      ),
    )
    .orderBy(sql`${mailbox.nextSyncAt} asc nulls first`)
    .limit(1)
    .for("update", { skipLocked: true });
  const [box] = await db
    .update(mailbox)
    .set({ syncClaimedAt: now })
    .where(inArray(mailbox.id, due))
    .returning();
  if (!box) return null;

  const reload = async () =>
    (await db.select().from(mailbox).where(eq(mailbox.id, box.id)))[0] ?? box;
  let every = 15;
  try {
    const service = await connect(box);
    every = service.every;
    await pushChanges(db, service, box);
    await service.pull(db, box);
    const current = await reload();
    // Import only with what is left over this minute, so daily use is never held up by it.
    const affordable = service.canImport();
    if (current.syncState === "importing" && affordable) await service.importNext(db, current);
    const importing = (await reload()).syncState === "importing";
    const wait = !importing ? service.every : affordable ? 0 : 5;
    await db
      .update(mailbox)
      .set({
        syncClaimedAt: null,
        syncFailures: 0,
        syncedAt: new Date(),
        nextSyncAt: new Date(Date.now() + wait * 1000),
      })
      .where(eq(mailbox.id, box.id));
    await settled?.(box, null);
  } catch (error) {
    const lost = error instanceof AccessEnded;
    if (!lost) console.error(`Syncing a mailbox (${box.provider}) failed, will try again:`, error);
    await db
      .update(mailbox)
      .set({
        syncClaimedAt: null,
        syncFailures: sql`${mailbox.syncFailures} + 1`,
        nextSyncAt: new Date(
          Date.now() + Math.min(Math.min(every, 60) * 2 ** box.syncFailures, LONGEST_REST) * 1000,
        ),
        ...(lost && { syncState: "reconnect" as const }),
      })
      .where(eq(mailbox.id, box.id));
    await settled?.(box, error);
  }
  return box;
}
