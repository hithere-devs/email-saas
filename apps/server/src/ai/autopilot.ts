import type { LanguageModel } from "ai";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "../db";
import { activity, autopilot, mailbox, message, rule, thread } from "../db/schema";
import { applyRules, getAutopilot, LOOK_BACK_DAYS } from "../mail/autopilot-rules";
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

const on = sql`coalesce(${autopilot.enabled}, true)`;
const unclaimed = () =>
  and(
    lt(thread.prepareAttempts, MAX_ATTEMPTS),
    or(
      isNull(thread.prepareClaimedAt),
      lt(thread.prepareClaimedAt, new Date(Date.now() - 5 * 60_000)),
    ),
  );

/** Takes one conversation for this worker. Others skip it until the claim runs out. */
async function claim(db: Db, where: ReturnType<typeof and>, oldestFirst = false) {
  const next = db
    .select({ id: thread.id })
    .from(thread)
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .leftJoin(autopilot, eq(autopilot.userId, mailbox.userId))
    .where(and(where, unclaimed(), on))
    .orderBy(oldestFirst ? asc(thread.lastMessageAt) : desc(thread.lastMessageAt))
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
  const messages = await db
    .select({
      from: message.from,
      sentAt: message.sentAt,
      outgoing: message.outgoing,
      text: message.text,
    })
    .from(message)
    .where(eq(message.threadId, found.id))
    .orderBy(asc(message.sentAt));
  return { found, box, messages, me: await writerFor(db, box) };
}

export async function writerFor(
  db: Db,
  box: { userId: string; name: string; address: string },
): Promise<Writer> {
  const { style, about, timeZone } = await getAutopilot(db, box.userId);
  return { name: box.name, address: box.address, style, about, timeZone };
}

/** Nothing new arrived while the model was reading, so its answer still fits. */
const unchanged = (found: typeof thread.$inferSelect) =>
  and(eq(thread.id, found.id), eq(thread.lastMessageAt, found.lastMessageAt));

/** Reads the newest conversation that has not been read yet. Returns false when there is none. */
export async function prepareNext(
  db: Db,
  model: LanguageModel,
  { now = new Date(), signal }: Options = {},
) {
  const claimed = await claim(
    db,
    and(
      isNull(thread.preparedAt),
      sql`${thread.status} <> 'trash'`,
      gt(thread.lastMessageAt, new Date(now.getTime() - LOOK_BACK_DAYS * DAY)),
    ),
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
        .where(and(eq(rule.userId, box.userId), eq(rule.enabled, true), isNull(rule.fromAddress)))
        .orderBy(asc(rule.createdAt));
  const result = await orRelease(
    db,
    found.id,
    signal,
    prepareConversation(
      model,
      { subject: found.subject, messages },
      me,
      rules.map((r) => r.text),
      now,
      signal,
    ),
  );

  // A reply that promised something brings a finished conversation back.
  const promised = latest.outgoing && found.status === "done" && result.lane === "reply";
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
      ...(!movedByPerson && { lane: result.lane, sortedBy: "model" as const }),
      ...(promised && { status: "inbox" as const }),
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

const plainNudge = (to: string, me: string) =>
  `Hi ${to},\n\nJust checking in on this. Is there anything you need from me?\n\n${me}`;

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
      sql`${thread.lastMessageAt} < ${now.toISOString()}::timestamptz - make_interval(days => coalesce(${autopilot.followUpDays}, 3))`,
      or(isNull(thread.snoozedUntil), lt(thread.snoozedUntil, now)),
    ),
    true,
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

/** Learns how one person writes, once they have sent enough, and again every week. */
export async function learnNext(
  db: Db,
  model: LanguageModel,
  { now = new Date(), signal }: Options = {},
) {
  const [due] = await db
    .select({ userId: mailbox.userId, name: mailbox.name })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .leftJoin(autopilot, eq(autopilot.userId, mailbox.userId))
    .where(
      and(
        eq(message.outgoing, true),
        on,
        sql`${autopilot.styleBy} is distinct from 'person'`,
        or(
          isNull(autopilot.styleAt),
          and(
            lt(autopilot.styleAt, new Date(now.getTime() - 7 * DAY)),
            gt(message.sentAt, autopilot.styleAt),
          ),
        ),
      ),
    )
    .groupBy(mailbox.userId, mailbox.name)
    .having(sql`count(*) >= 5`)
    .limit(1);
  if (!due) return false;
  const sent = await db
    .select({ text: message.text })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(and(eq(mailbox.userId, due.userId), eq(message.outgoing, true)))
    .orderBy(desc(message.sentAt))
    .limit(15);
  // Marked before asking, so a model that fails is not asked again every second.
  const mark = { styleAt: now };
  await db
    .insert(autopilot)
    .values({ userId: due.userId, ...mark })
    .onConflictDoUpdate({ target: autopilot.userId, set: mark });
  const style = await learnStyle(
    model,
    due.name,
    sent.map((m) => m.text),
    signal,
  );
  if (style)
    await db
      .update(autopilot)
      .set({ style, styleBy: "model" })
      // The person may have written their own while the model was busy.
      .where(
        and(eq(autopilot.userId, due.userId), sql`${autopilot.styleBy} is distinct from 'person'`),
      );
  return true;
}
