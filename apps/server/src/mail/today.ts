import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  not,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { closest } from "../ai/lessons";
import type { Db } from "../db";
import { mailbox, message, type Person, teamCase, teamShare, thread } from "../db/schema";
import { hasPlan } from "../features/followups/runs";
import { chooseFor } from "../features/followups/start";
import { getFeature } from "../features/settings";
import { boxesFor, findMailbox, inView, may } from "./access";
import { toRead } from "./autopilot-rules";
import { signatureHtml, textToHtml } from "./html";
import { getNotices } from "./notices";
import { queueDraft, saveDraft } from "./outbox";
import { rowFor } from "./threads";

type Latest = { from: Person; to: Person[]; cc: Person[]; outgoing: boolean };

/** Everyone in the latest message except the reader. */
export function replyRecipients(latest: Latest, myAddress: string) {
  const mine = myAddress.toLowerCase();
  const seen = new Set([mine]);
  const others = (people: Person[]) =>
    people.filter(({ address }) => {
      const key = address.toLowerCase();
      return !seen.has(key) && seen.add(key);
    });
  const to = others(latest.outgoing ? latest.to : [latest.from, ...latest.to]);
  return { to, cc: others(latest.cc) };
}

async function latestMessages(db: Db, threadIds: string[]) {
  if (!threadIds.length) return new Map<string, Latest & { text: string; sentAt: Date }>();
  const rows = await db
    .selectDistinctOn([message.threadId], {
      threadId: message.threadId,
      from: message.from,
      to: message.to,
      cc: message.cc,
      text: message.text,
      sentAt: message.sentAt,
      outgoing: message.outgoing,
    })
    .from(message)
    .where(inArray(message.threadId, threadIds))
    .orderBy(message.threadId, desc(message.sentAt));
  return new Map(rows.map(({ threadId, ...row }) => [threadId, row]));
}

const MINUTES_TO_READ = 2;

/**
 * Whether autopilot has had its chance. The simple rules mistake some notices for questions, so
 * their guess is not shown as a decision before a first try has given an answer or failed.
 */
const hadItsChance = () =>
  or(
    ne(thread.sortedBy, "rules"),
    isNotNull(thread.preparedAt),
    gt(thread.prepareAttempts, 1),
    and(
      eq(thread.prepareAttempts, 1),
      or(
        isNull(thread.prepareClaimedAt),
        lte(thread.prepareClaimedAt, new Date(Date.now() - MINUTES_TO_READ * 60_000)),
      ),
    ),
  );

/** What Today leaves to others: mail they have, and mailboxes this person can only read. */
export async function forMe(db: Db, userId: string) {
  const { on, settings } = await getFeature(db, userId, "team");
  if (!on) return undefined;
  const mayAnswer = may(userId, "answer", thread.mailboxId);
  if (settings.today === "all") return mayAnswer;
  const holder = db
    .select({ id: teamCase.assignedTo })
    .from(teamCase)
    .where(eq(teamCase.threadId, thread.id));
  const shared = db
    .select({ id: teamShare.mailboxId })
    .from(teamShare)
    .where(eq(teamShare.mailboxId, thread.mailboxId));
  return and(
    mayAnswer,
    settings.today === "open"
      ? sql`coalesce(${holder}, ${userId}) = ${userId}`
      : or(notExists(shared), sql`${holder} = ${userId}`),
  );
}

/**
 * The day's mail as decisions: what needs an answer, who to chase, and what to skim.
 * All of it newest first, so today's mail comes before what was left from earlier.
 */
export async function getToday(
  db: Db,
  userId: string,
  {
    reading = false,
    mailboxId,
  }: { /** A model is connected. */ reading?: boolean; mailboxId?: string } = {},
) {
  const here = and(
    inView(db, userId, mailboxId, thread.mailboxId),
    await forMe(db, userId),
    eq(thread.status, "inbox"),
    or(isNull(thread.snoozedUntil), lte(thread.snoozedUntil, new Date())),
  );
  // Where autopilot is off, nothing will read the mail, so there is nothing to wait for.
  const notRead = inArray(
    thread.mailboxId,
    db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.autopilotOn, false)),
  );
  const row = rowFor(userId);
  const columns = { ...row, choices: thread.choices };
  const [notices, decisions, followUps, skim, boxes] = await Promise.all([
    getNotices(db, userId, mailboxId),
    db
      .select(columns)
      .from(thread)
      .where(and(here, eq(thread.lane, "reply"), reading ? or(hadItsChance(), notRead) : undefined))
      .orderBy(desc(thread.lastMessageAt))
      .limit(50),
    db
      .select(columns)
      .from(thread)
      .where(
        and(
          here,
          eq(thread.lane, "waiting"),
          sql`jsonb_array_length(${thread.choices}) > 0`,
          not(hasPlan),
        ),
      )
      .orderBy(desc(thread.lastMessageAt))
      .limit(50),
    db
      .select(row)
      .from(thread)
      .where(and(here, inArray(thread.lane, ["read", "rest"])))
      .orderBy(asc(thread.lane), desc(thread.lastMessageAt))
      .limit(100),
    boxesFor(db, userId),
  ]);
  const cards = [...decisions, ...followUps];
  const latest = await latestMessages(
    db,
    cards.map((card) => card.id),
  );
  const withLatest = (rows: typeof cards) =>
    rows.flatMap((row) => {
      const last = latest.get(row.id);
      const box = boxes.find((b) => b.id === row.mailboxId);
      if (!last || !box) return [];
      const { from, text, sentAt, outgoing } = last;
      return [
        {
          ...row,
          latest: { from, text, sentAt, outgoing },
          replyTo: replyRecipients(last, box.address),
        },
      ];
    });
  return {
    ...notices,
    decisions: withLatest(decisions),
    followUps: withLatest(followUps),
    skim,
  };
}

/** Conversations autopilot still has to read. Ones it gave up on are not counted. */
export async function countUnprepared(db: Db, userId: string, mailboxId?: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(thread)
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        inView(db, userId, mailboxId, thread.mailboxId),
        eq(mailbox.autopilotOn, true),
        toRead(),
        sql`${thread.prepareAttempts} < 3`,
        eq(thread.status, "inbox"),
      ),
    );
  return row?.n ?? 0;
}

/** Queues a reply to everyone in the conversation, signed the way that mailbox signs. */
export async function answerThread(
  db: Db,
  userId: string,
  {
    threadId,
    text,
    track = false,
    fileIds = [],
    sendAt,
    followUp,
    written,
  }: {
    threadId: string;
    text: string;
    track?: boolean;
    fileIds?: string[];
    sendAt?: Date;
    written?: string;
    followUp?: Parameters<typeof chooseFor>[3];
  },
) {
  const [found] = await db
    .select({ subject: thread.subject, mailboxId: thread.mailboxId, choices: thread.choices })
    .from(thread)
    .where(and(eq(thread.id, threadId), may(userId, "answer", thread.mailboxId)));
  const box = found && (await findMailbox(db, userId, found.mailboxId, "answer"));
  const last = (await latestMessages(db, [threadId])).get(threadId);
  if (!found || !box || !last) return null;
  const { to, cc } = replyRecipients(last, box.address);
  if (!to.length) return null;
  const id = crypto.randomUUID();
  const ready = found.choices.map((c) => c.text);
  const saved = await saveDraft(db, userId, {
    id,
    mailboxId: found.mailboxId,
    threadId,
    to,
    cc,
    bcc: [],
    subject: /^re:/i.test(found.subject) ? found.subject : `Re: ${found.subject}`,
    html: textToHtml(text) + signatureHtml(box.signature),
    track,
    fileIds,
    written: written ?? closest(ready, text) ?? undefined,
  });
  if (!saved) return null;
  if (followUp) await chooseFor(db, userId, id, followUp);
  const queued = await queueDraft(db, userId, id, sendAt);
  return queued && { id, sendAt: queued.leavesAt, held: queued.status === "held" };
}
