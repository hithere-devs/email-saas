import type { LanguageModel } from "ai";
import { and, asc, desc, eq, gt, inArray, isNull, lt, not, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db";
import { activity, mailbox, message, rule, thread } from "../db/schema";
import { freeNote, rememberOffer, usedTimes } from "../features/calendar/free";
import { withFileText } from "../features/documents/documents";
import { hasPlan } from "../features/followups/runs";
import { withNotes } from "../features/people/ai";
import { applyRules, lookBack, toRead, wantsSomething } from "../mail/autopilot-rules";
import { getPreferences } from "../mail/preferences";
import { otherPeople } from "../mail/rules";
import { lessonsFor } from "./lessons";
import { learnStyle, prepareConversation, writeNudge } from "./prepare";
import type { Writer } from "./prompt";

const DAY = 86_400_000;
const MAX_ATTEMPTS = 3;

type Options = { now?: Date; signal?: AbortSignal };

/** Hands a conversation back untouched when background work is told to step aside. */
async function orRelease<T>(db: Db, id: string, signal: AbortSignal | undefined, work: Promise<T>) {
  try {
    return await work;
  } catch (error) {
    if (signal?.aborted)
      await db
        .update(thread)
        .set({
          prepareClaimedAt: null,
          prepareAttempts: sql`greatest(${thread.prepareAttempts} - 1, 0)`,
        })
        .where(eq(thread.id, id));
    throw error;
  }
}

const unclaimed = () =>
  and(
    lt(thread.prepareAttempts, MAX_ATTEMPTS),
    or(
      isNull(thread.prepareClaimedAt),
      lt(thread.prepareClaimedAt, new Date(Date.now() - 5 * 60_000)),
    ),
  );

/** Takes one conversation for this worker. Others skip it until the claim runs out. */
async function claim(db: Db, where: SQL | undefined, order: SQL[]) {
  const next = db
    .select({ id: thread.id })
    .from(thread)
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(and(where, unclaimed(), eq(mailbox.autopilotOn, true)))
    .orderBy(...order)
    .limit(1)
    .for("update", { of: thread, skipLocked: true });
  const [found] = await db
    .update(thread)
    .set({
      prepareClaimedAt: new Date(),
      prepareAttempts: sql`${thread.prepareAttempts} + 1`,
    })
    .where(inArray(thread.id, next))
    .returning();
  if (!found) return null;
  const [box] = await db.select().from(mailbox).where(eq(mailbox.id, found.mailboxId));
  if (!box) return null;
  const rows = await db
    .select({
      id: message.id,
      from: message.from,
      to: message.to,
      cc: message.cc,
      sentAt: message.sentAt,
      outgoing: message.outgoing,
      text: message.text,
    })
    .from(message)
    // The answer that someone is away is not theirs. With it, the mail would look answered.
    .where(and(eq(message.threadId, found.id), eq(message.away, false)))
    .orderBy(asc(message.sentAt));
  const messages = await withFileText(db, box.userId, found.id, rows);
  const me = await withNotes(db, box.userId, found.people, await writerFor(db, box));
  return { found, box, messages, me };
}

export async function writerFor(
  db: Db,
  box: Pick<
    typeof mailbox.$inferSelect,
    "id" | "userId" | "name" | "address" | "style" | "about" | "signature"
  >,
): Promise<Writer> {
  const { timeZone } = await getPreferences(db, box.userId);
  const { name, address, about, signature } = box;
  const learned = (await lessonsFor(db, box.userId, [box.id])).get(box.id);
  const style = [
    box.style,
    learned && `What they changed in earlier drafts, so do it right away:\n${learned}`,
  ]
    .filter(Boolean)
    .join("\n");
  return { name, address, style, about, signature, timeZone };
}

/** Nothing new arrived while the model was reading, so its answer still fits. */
const unchanged = (found: typeof thread.$inferSelect) =>
  and(eq(thread.id, found.id), eq(thread.lastMessageAt, found.lastMessageAt));

/**
 * What seems to want something comes first, because Today waits for it. A first try goes before a
 * second one, so mail that keeps failing does not hold up the rest. Then newest first.
 */
const readingOrder = [
  sql`(${wantsSomething}) desc`,
  asc(thread.prepareAttempts),
  desc(thread.lastMessageAt),
];

/** Reads the next conversation that has not been read yet. Returns false when there is none. */
export async function prepareNext(
  db: Db,
  model: LanguageModel,
  { now = new Date(), signal }: Options = {},
) {
  const claimed = await claim(
    db,
    and(toRead(now), inArray(thread.status, ["inbox", "done"])),
    readingOrder,
  );
  if (!claimed) return false;
  const { found, box, messages, me } = claimed;
  const latest = messages.at(-1);
  if (!latest) return true;

  const rules = latest.outgoing
    ? []
    : await db
        .select()
        .from(rule)
        .where(
          and(
            eq(rule.userId, box.userId),
            eq(rule.enabled, true),
            isNull(rule.fromAddress),
            or(isNull(rule.mailboxId), eq(rule.mailboxId, box.id)),
          ),
        )
        .orderBy(asc(rule.createdAt));
  // With the calendar on, answers about meeting use times that are really free.
  const free = latest.outgoing ? null : await freeNote(db, box.userId, now);
  const answer = await orRelease(
    db,
    found.id,
    signal,
    prepareConversation(
      model,
      { subject: found.subject, messages },
      { ...me, freeTimes: free?.text },
      rules.map((r) => r.text),
      now,
      signal,
    ),
  );

  // In a note to yourself there is no one to wait for or to answer.
  const toSelf = latest.outgoing && !otherPeople([...latest.to, ...latest.cc], box.address).length;
  const result = !toSelf
    ? answer
    : answer.lane === "waiting"
      ? { ...answer, lane: "read" as const, ask: null, dueAt: null, choices: [] }
      : { ...answer, choices: [] };
  // A reply that promised something brings a finished conversation back.
  const promised = latest.outgoing && found.status === "done" && result.lane === "reply";
  // Sent mail was only open here to wait for an answer. When there is none to wait for, it is filed
  // again, and not put in the inbox of the mail service.
  const settled =
    found.lane === "waiting" &&
    found.status === "inbox" &&
    found.remoteStatus === "done" &&
    (result.lane === "read" || result.lane === "rest");
  const movedByPerson = found.sortedBy === "person";
  const [saved] = await db
    .update(thread)
    .set({
      ask: result.ask,
      summary: result.summary,
      dueAt: result.dueAt,
      choices: result.choices,
      preparedAt: now,
      prepareClaimedAt: null,
      prepareAttempts: 0,
      ...noticeFrom(result, latest, now),
      ...(!movedByPerson && { lane: result.lane, sortedBy: "model" as const }),
      ...(promised && { status: "inbox" as const }),
      ...(!movedByPerson && settled && { status: "done" as const }),
    })
    .where(unchanged(found))
    .returning({ id: thread.id });
  if (!saved) {
    // Something new came in. Leave it unread by autopilot and let the next round have it.
    await db
      .update(thread)
      .set({ prepareClaimedAt: null, prepareAttempts: 0 })
      .where(eq(thread.id, found.id));
    return true;
  }
  if (free)
    await rememberOffer(db, box.userId, {
      threadId: found.id,
      times: usedTimes(
        free,
        result.choices.map((c) => c.text),
      ),
    });
  if (promised)
    await db.insert(activity).values({
      threadId: found.id,
      text: `Brought back, because you said you would: ${result.ask ?? "follow up"}`,
      before: { status: "done" },
    });
  const matched = result.rules.flatMap((n) => rules[n - 1] ?? []);
  if (matched.length) await applyRules(db, found.id, matched);
  return true;
}

const NOTICE_DAYS = 3;
/** Keeps a notice only while it is news, or while its date is still ahead. */
function noticeFrom(
  { lane, notice, noticeUntil }: Awaited<ReturnType<typeof prepareConversation>>,
  latest: { outgoing: boolean; sentAt: Date },
  now: Date,
) {
  const fresh = latest.sentAt.getTime() > now.getTime() - NOTICE_DAYS * DAY;
  const ahead = Boolean(noticeUntil && noticeUntil > now);
  const matters = notice && !latest.outgoing && lane !== "reply" && (fresh || ahead);
  return matters && !(noticeUntil && !ahead)
    ? { notice, noticeUntil, noticeState: "new" as const }
    : { notice: null, noticeUntil: null, noticeState: null };
}

const plainNudge = (to: string, me: string) =>
  `Hi ${to},\n\nJust checking in on this. Is there anything you need from me?\n\n${me}`;

const someoneElse = sql`exists (
  select 1 from jsonb_array_elements(${thread.people}) p
  where lower(p.value ->> 'address') <> lower(${mailbox.address})
)`;

/** Prepares a follow-up for the longest unanswered conversation. Works without a model too. */
export async function nudgeNext(
  db: Db,
  model: LanguageModel | null,
  { now = new Date(), signal }: Options = {},
) {
  const claimed = await claim(
    db,
    and(
      eq(thread.lane, "waiting"),
      eq(thread.status, "inbox"),
      sql`jsonb_array_length(${thread.choices}) = 0`,
      sql`${thread.lastMessageAt} < ${now.toISOString()}::timestamptz - make_interval(days => ${mailbox.followUpDays})`,
      // After that it is too late to ask.
      gt(thread.lastMessageAt, lookBack(now)),
      someoneElse,
      // A plan the person chose does this in its own way.
      not(hasPlan),
      or(isNull(thread.snoozedUntil), lt(thread.snoozedUntil, now)),
    ),
    [asc(thread.lastMessageAt)],
  );
  if (!claimed) return false;
  const { found, messages, me } = claimed;
  const to = found.people[0]?.name.split(" ")[0] ?? "there";
  const mine = me.name.split(" ")[0] ?? me.name;
  const text = model
    ? await orRelease(
        db,
        found.id,
        signal,
        writeNudge(model, { subject: found.subject, messages }, me, now, signal),
      )
    : plainNudge(to, mine);
  await db
    .update(thread)
    .set({
      choices: [{ label: "Send a nudge", text: text || plainNudge(to, mine) }],
      prepareClaimedAt: null,
      prepareAttempts: 0,
    })
    .where(unchanged(found));
  return true;
}

/** Learns how someone writes from one mailbox, once they have sent enough, and again every week. */
export async function learnNext(
  db: Db,
  model: LanguageModel,
  { now = new Date(), signal }: Options = {},
) {
  const byPerson = sql`${mailbox.styleBy} is not distinct from 'person'`;
  const [due] = await db
    .select({ id: mailbox.id, name: mailbox.name })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        eq(message.outgoing, true),
        eq(message.away, false),
        eq(mailbox.autopilotOn, true),
        not(byPerson),
        or(
          isNull(mailbox.styleAt),
          and(
            lt(mailbox.styleAt, new Date(now.getTime() - 7 * DAY)),
            gt(message.sentAt, mailbox.styleAt),
          ),
        ),
      ),
    )
    .groupBy(mailbox.id, mailbox.name)
    .having(sql`count(*) >= 5`)
    .limit(1);
  if (!due) return false;
  const sent = await db
    .select({ text: message.text })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(and(eq(thread.mailboxId, due.id), eq(message.outgoing, true), eq(message.away, false)))
    .orderBy(desc(message.sentAt))
    .limit(15);
  // Marked before asking, so a model that fails is not asked again every second.
  await db.update(mailbox).set({ styleAt: now }).where(eq(mailbox.id, due.id));
  const style = await learnStyle(
    model,
    due.name,
    sent.map((m) => m.text),
    signal,
  );
  if (style)
    await db
      .update(mailbox)
      .set({ style, styleBy: "model" })
      // The person may have written their own while the model was busy.
      .where(and(eq(mailbox.id, due.id), not(byPerson)));
  return true;
}
