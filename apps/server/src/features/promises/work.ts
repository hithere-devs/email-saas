import { generateText, type LanguageModel, Output } from "ai";
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { calendar, fromLocal, localTime, matchWeekday } from "../../ai/clock";
import { asEmails, quote, untrusted } from "../../ai/prompt";
import type { Db } from "../../db";
import { mailbox, message, type Person, promise, promiseRead, thread } from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import { otherPeople } from "../../mail/rules";
import { tell } from "../phone/tell";
import { usersWith } from "../settings";

/* What people said they would do, found in their emails. */

const DAY = 86_400_000;
/** What was said longer ago is not brought up when someone turns this on. */
const LOOK_BACK = 14 * DAY;
const MAX_ATTEMPTS = 3;

/** Most mail promises nothing, so a model only reads what could. Other languages always could. */
const couldPromise = (text: string) =>
  /(?:(?!\p{Script=Latin})\p{L}[\p{M}\s]*){8}/u.test(text) ||
  /\b(will|i'?ll|we'?ll|won'?t forget|going to|let me|get back|follow up|promis|by (mon|tues|wednes|thurs|fri|satur|sun)day|by (end|the end|tomorrow|tonight|next|eod)|tomorrow|next week|werde|voy a|je vais|kal tak|kar dunga|kar deta|bhej)\b/i.test(
    text,
  );

const found = z.object({
  promises: z.array(
    z.object({
      quote: z.string(),
      by: z.enum(["user", "other"]),
      name: z.string(),
      what: z.string(),
      dueSaid: z.string().nullable(),
      dueAt: z.string().nullable(),
    }),
  ),
  done: z.array(z.number()),
});
type Mail = {
  from: Person;
  to: Person[];
  cc: Person[];
  sentAt: Date;
  outgoing: boolean;
  text: string;
};
type Known = { what: string; mine: boolean };

export async function readPromises(
  model: LanguageModel,
  { subject, messages, fresh }: { subject: string; messages: Mail[]; fresh: number },
  me: { name: string; address: string; timeZone: string },
  known: Known[],
  now: Date,
  signal?: AbortSignal,
) {
  const { output } = await generateText({
    model,
    reasoning: "none",
    temperature: 0,
    maxOutputTokens: 900,
    abortSignal: signal,
    output: Output.object({ schema: found }),
    instructions: `You keep a list of promises made in email for ${me.name} <${me.address}>, called "the user". ${untrusted}

Answer in JSON with these keys:

promises: what someone clearly said they themselves will do, in the ${fresh === 1 ? "last email" : `last ${fresh} emails`}. Usually there is none, and then it is []. A promise names something to do or send for the other side. Not a promise: a question, a request to someone else, "I will be at the office", "let me know", "looking forward", what a program or a company does by itself, polite phrases, and what is already done.
  quote: the exact words of the promise, copied from the email.
  by: "user" when the user wrote it, "other" when someone else did.
  name: who made it.
  what: what they will do, at most 10 words, starting with a verb, like "Send the signed contract".
  dueSaid: the exact words that say until when, like "by Friday", or null.
  dueAt: that time as YYYY-MM-DDTHH:MM, or YYYY-MM-DD without a time. Look weekdays up in the calendar. Null if dueSaid is null.
done: numbers from the list of open promises that an email shows were carried out or are no longer needed. Otherwise [].`,
    prompt: `${calendar(now, me.timeZone)}
Subject: ${quote(subject)}
${asEmails(messages, me.timeZone)}

Open promises:
${known.map((k, i) => `${i + 1}. ${k.mine ? me.name : "The other side"}: ${k.what}`).join("\n") || "none"}`,
  });
  return output;
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Reads the next conversation for promises. Returns false when there is none to read. */
export async function readNext(
  db: Db,
  model: LanguageModel | null,
  { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {},
) {
  const people = await usersWith(db, "promises");
  if (!model || !people.length) return false;
  const stale = new Date(now.getTime() - 5 * 60_000);
  const [next] = await db
    .select({ thread, box: mailbox, read: promiseRead })
    .from(thread)
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .leftJoin(promiseRead, eq(promiseRead.threadId, thread.id))
    .where(
      and(
        inArray(
          mailbox.userId,
          people.map((p) => p.userId),
        ),
        inArray(thread.status, ["inbox", "done"]),
        sql`${thread.lane} <> 'rest'`,
        gt(thread.lastMessageAt, new Date(now.getTime() - LOOK_BACK)),
        or(isNull(promiseRead.readTo), lt(promiseRead.readTo, thread.lastMessageAt)),
        or(isNull(promiseRead.claimedAt), lt(promiseRead.claimedAt, stale)),
        or(isNull(promiseRead.attempts), lt(promiseRead.attempts, MAX_ATTEMPTS)),
      ),
    )
    .orderBy(sql`${thread.lastMessageAt} desc`)
    .limit(1);
  if (!next) return false;
  const { box } = next;
  const settings = people.find((p) => p.userId === box.userId)?.settings;
  const since = next.read?.readTo ?? new Date(now.getTime() - LOOK_BACK);
  const readTo = next.thread.lastMessageAt;
  const finish = async () => {
    await db
      .insert(promiseRead)
      .values({ threadId: next.thread.id, readTo })
      .onConflictDoUpdate({
        target: promiseRead.threadId,
        set: { readTo, claimedAt: null, attempts: 0 },
      });
    return true;
  };
  if (!settings || (settings.mailboxIds && !settings.mailboxIds.includes(box.id))) return finish();
  const rows = await db
    .select()
    .from(message)
    .where(and(eq(message.threadId, next.thread.id), eq(message.away, false)))
    .orderBy(asc(message.sentAt));
  const fresh = rows.filter((m) => m.sentAt > since && !m.automated && !m.unsubscribeUrl);
  const open = await db
    .select()
    .from(promise)
    .where(and(eq(promise.threadId, next.thread.id), eq(promise.state, "open")))
    .orderBy(asc(promise.saidAt));
  if (!fresh.length || !(open.length || fresh.some((m) => couldPromise(m.text)))) return finish();
  // Claimed without moving on, so a crash lets someone else try again, a few times.
  const claim = { claimedAt: now, attempts: sql`${promiseRead.attempts} + 1` };
  await db
    .insert(promiseRead)
    .values({
      threadId: next.thread.id,
      readTo: new Date(since.getTime()),
      claimedAt: now,
      attempts: 1,
    })
    .onConflictDoUpdate({ target: promiseRead.threadId, set: claim });
  const { timeZone } = await getPreferences(db, box.userId);
  let answer: z.infer<typeof found>;
  try {
    answer = await readPromises(
      model,
      { subject: next.thread.subject, messages: rows, fresh: fresh.length },
      { name: box.name, address: box.address, timeZone },
      open,
      now,
      signal,
    );
  } catch (error) {
    if (signal?.aborted)
      await db
        .update(promiseRead)
        .set({ claimedAt: null, attempts: 0 })
        .where(eq(promiseRead.threadId, next.thread.id));
    throw error;
  }
  const have = new Set(open.map((p) => plain(p.what)));
  const values = answer.promises.flatMap((p): (typeof promise.$inferInsert)[] => {
    // The words must really be there. That keeps out what a model only imagined.
    const words = plain(p.quote);
    const said = words.length > 5 ? fresh.find((m) => plain(m.text).includes(words)) : undefined;
    const what = p.what
      .replace(/\s*\u2014\s*/g, ", ")
      .trim()
      .slice(0, 120);
    if (!said || !what || have.has(plain(what))) return [];
    const mine = said.outgoing;
    if (mine ? !settings.mine : !settings.theirs) return [];
    // A note to oneself has no other side.
    const others = otherPeople(mine ? [...said.to, ...said.cc] : [said.from], box.address);
    const [other] = others;
    if (!other) return [];
    have.add(plain(what));
    const due = p.dueAt ? fromLocal(p.dueAt, timeZone) : null;
    return [
      {
        threadId: next.thread.id,
        mine,
        name: other.name,
        address: other.address,
        what,
        quote: p.quote.trim().slice(0, 300),
        dueAt: due && matchWeekday(due, p.dueSaid ?? "", said.sentAt, timeZone),
        saidAt: said.sentAt,
      },
    ];
  });
  if (values.length) await db.insert(promise).values(values);
  const kept = settings.close
    ? answer.done.flatMap((n) => (open[n - 1] ? [(open[n - 1] as (typeof open)[number]).id] : []))
    : [];
  if (kept.length)
    await db
      .update(promise)
      .set({ state: "kept", closedBy: "model" })
      .where(and(inArray(promise.id, kept), eq(promise.state, "open")));
  return finish();
}

/** Says once that something the person promised is nearly due. */
export async function remind(db: Db, now = new Date()) {
  for (const { userId, settings } of await usersWith(db, "promises")) {
    if (!settings.tell) continue;
    const { timeZone } = await getPreferences(db, userId);
    // Not in the middle of the night, when a day begins.
    if (Number(localTime(now, timeZone).slice(11, 13)) < 8) continue;
    const due = await db
      .select({ promise, mailboxId: thread.mailboxId })
      .from(promise)
      .innerJoin(thread, eq(thread.id, promise.threadId))
      .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
      .where(
        and(
          eq(mailbox.userId, userId),
          eq(promise.state, "open"),
          eq(promise.mine, true),
          isNull(promise.remindedAt),
          gt(promise.dueAt, new Date(now.getTime() - 2 * DAY)),
          lt(promise.dueAt, new Date(now.getTime() + (settings.before + 1) * DAY)),
        ),
      )
      .limit(5);
    for (const { promise: p, mailboxId } of due) {
      await db.update(promise).set({ remindedAt: now }).where(eq(promise.id, p.id));
      await tell(db, userId, {
        kind: "promise",
        title: `You promised: ${p.what}`,
        body: `To ${p.name || p.address}${p.dueAt ? `, due ${localTime(p.dueAt, timeZone).slice(0, 10)}` : ""}`,
        url: "/mail/promises",
        tag: `promise-${p.id}`,
        mailboxId,
      });
    }
  }
}
