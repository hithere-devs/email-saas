import { and, asc, desc, eq, inArray, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { hourOn, localDay, nextDay } from "../../agent/pace";
import type { Db } from "../../db";
import {
  type FollowUpMode,
  type FollowUpResult,
  followUp,
  followUpMail,
  mailbox,
  message,
  outgoing,
  thread,
} from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import { otherPeople } from "../../mail/rules";
import { updateThreads } from "../../mail/threads";
import { type Hours, weekdayOf } from "../health/limits";
import { tell } from "../phone/tell";
import { type FeatureSettings, getFeature } from "../settings";
import type { Plan } from "./plans";

export type Run = typeof followUp.$inferSelect;
export type Settings = FeatureSettings<"followups">;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
const DAY = 86_400_000;

export const notFinished = ne(followUp.state, "finished");
/** Nothing of a plan moves while the feature is off. Written out, for use inside any query. */
export const turnedOn = sql`exists (
  select 1 from feature ff where ff.user_id = "follow_up"."user_id" and ff.name = 'followups' and ff."on"
)`;
/** For other parts of the app that would also write to someone who does not answer. */
export const hasPlan: SQL = sql`exists (
  select 1 from follow_up fu
  inner join feature ff on ff.user_id = fu.user_id and ff.name = 'followups' and ff."on"
  where fu.thread_id = "thread"."id" and fu.state <> 'finished'
)`;

export async function hoursFor(db: Db, userId: string, settings: Settings): Promise<Hours> {
  const { timeZone } = await getPreferences(db, userId);
  return {
    fromHour: settings.fromHour,
    // A day that ends before it starts would never have room.
    toHour: Math.max(settings.toHour, settings.fromHour + 1),
    weekdays: settings.weekdays,
    timeZone,
  };
}

/** The same moment when it is a good time to write, otherwise the start of the next good time. */
export function nextMoment(at: Date, { fromHour, toHour, weekdays, timeZone }: Hours) {
  let day = localDay(at, timeZone);
  for (let i = 0; i < 8; i++, day = nextDay(day)) {
    if (!weekdays.includes(weekdayOf(day)) || at >= hourOn(day, toHour, timeZone)) continue;
    return new Date(Math.max(at.getTime(), hourOn(day, fromHour, timeZone).getTime()));
  }
  return at;
}
const after = (from: Date, days: number, hours: Hours) =>
  nextMoment(new Date(from.getTime() + days * DAY), hours);

export class CannotFollowUp extends Error {}

/** Starts a plan for the last email that was sent in a conversation. A plan before it ends. */
export async function startRun(
  db: Db,
  userId: string,
  {
    threadId,
    plan,
    mode,
    automatic = false,
    now = new Date(),
  }: {
    threadId: string;
    plan: Pick<Plan, "id" | "name" | "steps">;
    mode?: FollowUpMode | null;
    automatic?: boolean;
    now?: Date;
  },
) {
  const { settings } = await getFeature(db, userId, "followups");
  const hours = await hoursFor(db, userId, settings);
  const first = plan.steps[0];
  if (!first) throw new CannotFollowUp("That plan has no steps.");
  return db.transaction(async (tx) => {
    // Locked, so an automatic start and a person's own cannot both happen.
    const [found] = await tx
      .select({ thread, address: mailbox.address })
      .from(thread)
      .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
      .where(and(eq(thread.id, threadId), eq(mailbox.userId, userId)))
      .for("update", { of: thread });
    if (!found) throw new CannotFollowUp("That conversation no longer exists.");
    const { address } = found;
    const messages = await tx
      .select({
        to: message.to,
        cc: message.cc,
        sentAt: message.sentAt,
        outgoing: message.outgoing,
        automated: message.automated,
      })
      .from(message)
      .where(and(eq(message.threadId, threadId), eq(message.away, false)))
      .orderBy(asc(message.sentAt));
    const last = messages.findLast((m) => m.outgoing);
    if (!last) throw new CannotFollowUp("You have not written in this conversation yet.");
    if (messages.some((m) => !m.outgoing && !m.automated && m.sentAt > last.sentAt))
      throw new CannotFollowUp("They have already answered.");
    const people = otherPeople([...last.to, ...last.cc], address);
    if (!people.length) throw new CannotFollowUp("This email went to nobody else.");

    const before = await tx
      .update(followUp)
      .set({ state: "finished", result: "replaced", finishedAt: now, claimedAt: null })
      .where(and(eq(followUp.threadId, threadId), notFinished))
      .returning();
    for (const run of before) await dropUnsent(tx, run);
    const due = after(last.sentAt, first.days, hours);
    const [run] = await tx
      .insert(followUp)
      .values({
        userId,
        mailboxId: found.thread.mailboxId,
        threadId,
        threadIds: [threadId],
        planId: plan.id,
        planName: plan.name,
        steps: plan.steps,
        mode: mode ?? settings.mode,
        addresses: [...new Set(people.map((p) => p.address.toLowerCase()))],
        automatic,
        startedAt: last.sentAt,
        lastSentAt: last.sentAt,
        dueAt: due > now ? due : nextMoment(now, hours),
      })
      .returning();
    if (!run) throw new Error("The plan was not started.");
    // A nudge from autopilot would be a second follow-up. Being done already does not end the plan.
    if (found.thread.lane === "waiting")
      await tx
        .update(thread)
        .set({ choices: [], ...(found.thread.status === "done" && { lane: "read" as const }) })
        .where(eq(thread.id, threadId));
    return run;
  });
}

/**
 * Removes the email of the current step, unless it is leaving or has left. Returns false when it
 * was too late for that. `claimed` is for the sender itself, which holds it at that moment.
 */
async function dropUnsent(db: Db | Tx, run: Pick<Run, "id">, { claimed = false } = {}) {
  const mails = await db
    .select()
    .from(followUpMail)
    .where(
      and(eq(followUpMail.followUpId, run.id), inArray(followUpMail.state, ["queued", "drafted"])),
    );
  for (const mail of mails) {
    const [row] = await db
      .select({ status: outgoing.status, updatedAt: outgoing.updatedAt })
      .from(outgoing)
      .where(eq(outgoing.id, mail.outgoingId));
    if (!row) continue;
    const loose = ["draft", "queued", "failed", ...(claimed ? ["sending"] : [])];
    if (!loose.includes(row.status)) return false;
    // What the person changed in Drafts is theirs now.
    if (mail.state === "drafted" && row.updatedAt.getTime() - mail.at.getTime() > 10_000) continue;
    const [gone] = await db
      .delete(outgoing)
      .where(
        and(
          eq(outgoing.id, mail.outgoingId),
          inArray(outgoing.status, loose as ("draft" | "queued")[]),
        ),
      )
      .returning({ id: outgoing.id });
    if (!gone) return false;
  }
  return true;
}

/** Forgets what was written for the next step, so it is written again when its time comes. */
async function unwrite(db: Db, run: Run, claimed: boolean) {
  if (!(await dropUnsent(db, run, { claimed }))) return false;
  await db
    .delete(followUpMail)
    .where(
      and(
        eq(followUpMail.followUpId, run.id),
        eq(followUpMail.step, run.step),
        ne(followUpMail.state, "sent"),
      ),
    );
  return true;
}

export async function finishRun(
  db: Db,
  run: Pick<Run, "id">,
  result: FollowUpResult,
  {
    now = new Date(),
    note = null,
    claimed = false,
  }: { now?: Date; note?: string | null; claimed?: boolean } = {},
) {
  const [done] = await db
    .update(followUp)
    .set({ state: "finished", result, note, finishedAt: now, claimedAt: null, dueAt: null })
    .where(and(eq(followUp.id, run.id), notFinished))
    .returning();
  if (!done) return null;
  await dropUnsent(db, done, { claimed });
  return done;
}

const date = (value: unknown) => (value ? new Date(value as string) : null);

/** Everything that happened since the plan started, in one look. */
async function look(db: Db, id: string) {
  const one = (where: SQL) => sql<boolean>`exists (
    select 1 from message m where m.thread_id = any("follow_up"."thread_ids") and ${where}
  )`;
  const [found] = await db
    .select({
      status: thread.status,
      lane: thread.lane,
      answered: one(
        sql`not m.outgoing and not m.automated and m.sent_at > "follow_up"."started_at"`,
      ),
      failed: one(
        sql`m.outgoing and m.sent_at >= "follow_up"."started_at" and m.delivery @> '[{"state":"failed"}]'::jsonb`,
      ),
      elsewhere: sql<boolean>`exists (
        select 1 from message m inner join thread t on t.id = m.thread_id
        where t.mailbox_id = "follow_up"."mailbox_id" and not m.outgoing and not m.automated
          and m.sent_at > "follow_up"."started_at"
          and lower(m."from" ->> 'address') = any("follow_up"."addresses")
      )`,
      clicked: sql<boolean>`exists (
        select 1 from tracking tr inner join message m on m.id = tr.message_id
        where m.thread_id = any("follow_up"."thread_ids") and m.sent_at >= "follow_up"."started_at"
          and tr.last_clicked_at is not null
      )`,
      awayAt: sql<Date | null>`(
        select max(m.sent_at) from message m
        where m.thread_id = any("follow_up"."thread_ids") and not m.outgoing and m.automated
          and m.sent_at > coalesce("follow_up"."away_at", "follow_up"."started_at")
          and lower(m."from" ->> 'address') = any("follow_up"."addresses")
      )`.mapWith(date),
      wroteAt: sql<Date | null>`(
        select max(m.sent_at) from message m
        where m.thread_id = any("follow_up"."thread_ids") and m.outgoing
      )`.mapWith(date),
    })
    .from(followUp)
    .innerJoin(thread, eq(thread.id, followUp.threadId))
    .where(eq(followUp.id, id));
  return found ?? null;
}

/**
 * Whether the next step still makes sense. "finished" and "moved" have been dealt with already.
 * It runs when a step is due, before a person's yes counts, and again as the email leaves.
 */
export async function review(
  db: Db,
  run: Run,
  settings: Settings,
  now: Date,
  { claimed = false } = {},
): Promise<"go" | "finished" | "moved"> {
  const seen = await look(db, run.id);
  const end = async (result: FollowUpResult, note?: string) => {
    await finishRun(db, run, result, { now, note, claimed });
    return "finished" as const;
  };
  if (!seen) return "finished";
  if (seen.answered) return end("answered");
  if (seen.failed) return end("failed", "The email could not be delivered.");
  if (seen.status === "trash" || seen.status === "spam")
    return end("stopped", "The conversation was thrown away.");
  if (seen.awayAt && settings.autoReply === "answer")
    return end("answered", "This was an automatic reply.");
  if (settings.stopOnOtherMail && seen.elsewhere)
    return end("answered", "They wrote to you in another conversation.");
  if (settings.stopOnClick && seen.clicked) return end("clicked");
  if (settings.stopWhenDone && seen.status === "done" && seen.lane === "waiting")
    return end("done");

  const hours = await hoursFor(db, run.userId, settings);
  const wait = (dueAt: Date, note: string | null, more: Partial<Run> = {}) =>
    db
      .update(followUp)
      .set({ state: "running", dueAt, note, claimedAt: null, attempts: 0, ...more })
      .where(and(eq(followUp.id, run.id), notFinished));

  if (seen.awayAt && settings.autoReply === "ignore")
    await db.update(followUp).set({ awayAt: seen.awayAt }).where(eq(followUp.id, run.id));
  else if (seen.awayAt) {
    if (!(await unwrite(db, run, claimed))) return "moved";
    const back = after(seen.awayAt, settings.pauseDays, hours);
    const due = run.dueAt && run.dueAt > back ? run.dueAt : back;
    await wait(due, "They seem to be away, so this waits longer.", { awayAt: seen.awayAt });
    return "moved";
  }
  // The person wrote again themselves, so the days are counted from there.
  if (seen.wroteAt && seen.wroteAt.getTime() - run.lastSentAt.getTime() > 1000) {
    if (!(await unwrite(db, run, claimed))) return "moved";
    const days = run.steps[run.step]?.days ?? settings.waitAfterLast;
    const due = after(seen.wroteAt, days, hours);
    await wait(due, "You wrote again, so the days are counted from then.", {
      lastSentAt: seen.wroteAt,
    });
    if (due > now || claimed) return "moved";
  }
  return "go";
}

/** Notes that the email of a step has left, and plans the next one. Safe to repeat. */
export async function stepSent(db: Db, outgoingId: string, now = new Date()) {
  const [found] = await db
    .select({ userId: followUp.userId })
    .from(followUpMail)
    .innerJoin(followUp, eq(followUp.id, followUpMail.followUpId))
    .where(eq(followUpMail.outgoingId, outgoingId));
  if (!found) return false;
  const { settings } = await getFeature(db, found.userId, "followups");
  const hours = await hoursFor(db, found.userId, settings);
  await db.transaction(async (tx) => {
    const [mail] = await tx
      .update(followUpMail)
      .set({ state: "sent", at: now, note: null })
      .where(and(eq(followUpMail.outgoingId, outgoingId), ne(followUpMail.state, "sent")))
      .returning();
    if (!mail) return;
    const [run] = await tx
      .select()
      .from(followUp)
      .where(eq(followUp.id, mail.followUpId))
      .for("update");
    if (!run) return;
    const [out] = await tx
      .select({ threadId: outgoing.threadId })
      .from(outgoing)
      .where(eq(outgoing.id, outgoingId));
    const threadIds = [...new Set([...run.threadIds, ...(out?.threadId ? [out.threadId] : [])])];
    const [last] = await tx
      .select({ at: message.sentAt })
      .from(message)
      .where(and(inArray(message.threadId, threadIds), eq(message.outgoing, true)))
      .orderBy(desc(message.sentAt))
      .limit(1);
    const lastSentAt = last && last.at > run.lastSentAt ? last.at : now;
    const step = mail.step + 1;
    const next = run.steps[step];
    await tx
      .update(followUp)
      .set({
        threadIds,
        lastSentAt,
        sent: run.sent + 1,
        ...(run.state !== "finished" && {
          step,
          state: "running" as const,
          note: null,
          claimedAt: null,
          attempts: 0,
          dueAt: next
            ? after(lastSentAt, next.days, hours)
            : new Date(now.getTime() + settings.waitAfterLast * DAY),
        }),
      })
      .where(eq(followUp.id, run.id));
  });
  return true;
}

/** Leaves the current step out and goes on to the one after it. */
export async function skipStep(db: Db, run: Run, note: string, now = new Date()) {
  const { settings } = await getFeature(db, run.userId, "followups");
  const hours = await hoursFor(db, run.userId, settings);
  if (!(await dropUnsent(db, run))) return false;
  const next = run.steps[run.step + 1];
  return db.transaction(async (tx) => {
    const [moved] = await tx
      .update(followUp)
      .set({
        step: run.step + 1,
        state: "running",
        note: null,
        claimedAt: null,
        attempts: 0,
        dueAt: next
          ? after(now, next.days, hours)
          : new Date(now.getTime() + settings.waitAfterLast * DAY),
      })
      .where(and(eq(followUp.id, run.id), eq(followUp.step, run.step), notFinished))
      .returning({ id: followUp.id });
    if (!moved) return false;
    await tx
      .insert(followUpMail)
      .values({
        followUpId: run.id,
        step: run.step,
        subject: "",
        text: "",
        state: "skipped",
        note,
        at: now,
      })
      .onConflictDoUpdate({
        target: [followUpMail.followUpId, followUpMail.step],
        set: { state: "skipped", note, at: now },
        setWhere: ne(followUpMail.state, "sent"),
      });
    return true;
  });
}

/** What is to happen when nobody answered the last one either. */
export async function endUnanswered(db: Db, run: Run, settings: Settings, now: Date) {
  const done = await finishRun(db, run, "unanswered", { now });
  if (!done) return;
  if (settings.afterLast === "done")
    await updateThreads(db, run.userId, run.threadIds, { status: "done" });
  if (settings.afterLast === "tell") {
    const [found] = await db
      .select({ subject: thread.subject })
      .from(thread)
      .where(eq(thread.id, run.threadId));
    await tell(db, run.userId, {
      kind: "followup",
      title: "No answer after the last follow-up",
      body: found?.subject ?? run.addresses.join(", "),
      url: "/mail/followups",
      tag: `followup-${run.id}`,
    });
  }
}

export async function findRun(db: Db, userId: string, id: string) {
  const [found] = await db
    .select()
    .from(followUp)
    .where(and(eq(followUp.id, id), eq(followUp.userId, userId)));
  return found ?? null;
}

/** Plans that something happened to: an answer, a failure, or an email that left or was changed. */
export const touched = (db: Db, limit = 100) =>
  db
    .select()
    .from(followUp)
    .where(
      and(
        notFinished,
        turnedOn,
        or(
          sql`exists (
            select 1 from message m where m.thread_id = any("follow_up"."thread_ids") and not m.outgoing
              and m.sent_at > greatest("follow_up"."started_at", "follow_up"."away_at")
          )`,
          sql`exists (
            select 1 from message m where m.thread_id = any("follow_up"."thread_ids") and m.outgoing
              and m.sent_at >= "follow_up"."started_at" and m.delivery @> '[{"state":"failed"}]'::jsonb
          )`,
          sql`"follow_up"."state" in ('queued', 'drafted') and not exists (
            select 1 from follow_up_mail fm inner join outgoing o on o.id = fm.outgoing_id
            where fm.follow_up_id = "follow_up"."id" and fm.step = "follow_up"."step"
              and (o.status in ('sending', 'queued')
                or ("follow_up"."state" = 'drafted' and o.status in ('draft', 'failed')))
          )`,
        ),
      ),
    )
    .limit(limit);

export const isDue = (now: Date) =>
  and(eq(followUp.state, "running"), lte(followUp.dueAt, now), turnedOn);
