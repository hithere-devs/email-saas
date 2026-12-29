import type { LanguageModel } from "ai";
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, max, or } from "drizzle-orm";
import { hourOn, localDay, nextDay } from "../../agent/pace";
import { writerFor } from "../../ai/autopilot";
import type { Db } from "../../db";
import {
  type FollowUpStep,
  followUp,
  followUpMail,
  mailbox,
  message,
  outgoing,
  tracking,
} from "../../db/schema";
import { signatureHtml, textToHtml } from "../../mail/html";
import { queueDraft, saveDraft } from "../../mail/outbox";
import { getPreferences } from "../../mail/preferences";
import { carefulMoment } from "../health/limits";
import { onNeverList } from "../health/never";
import { tell } from "../phone/tell";
import { getFeature } from "../settings";
import {
  endUnanswered,
  finishRun,
  hoursFor,
  isDue,
  nextMoment,
  notFinished,
  type Run,
  review,
  skipStep,
  stepSent,
  touched,
} from "./runs";
import { fillIn, hasGap, plainFollowUp, writeFollowUp } from "./write";

const MINUTE = 60_000;
const DAY = 86_400_000;
const CLAIM_MINUTES = 5;
const TRIES = 3;
/** Sending by itself this long after the planned day needs a person, for example after a break. */
const LATE_DAYS = 3;
/** Follow-ups that go out by themselves do not all leave in the same minute. */
const APART_MS = 90_000;

type Deps = { model?: LanguageModel | null; now?: Date; signal?: AbortSignal };

/** Does the next step that is due. Returns false when there is none. */
export async function followUpNext(db: Db, { model = null, now = new Date(), signal }: Deps = {}) {
  const next = db
    .select({ id: followUp.id })
    .from(followUp)
    .where(
      and(
        isDue(now),
        or(
          isNull(followUp.claimedAt),
          lt(followUp.claimedAt, new Date(now.getTime() - CLAIM_MINUTES * MINUTE)),
        ),
      ),
    )
    .orderBy(asc(followUp.dueAt))
    .limit(1)
    .for("update", { skipLocked: true });
  const [run] = await db
    .update(followUp)
    .set({ claimedAt: now })
    .where(inArray(followUp.id, next))
    .returning();
  if (!run) return false;
  try {
    await doStep(db, run, { model, now, signal });
  } catch (error) {
    // Later again, so one that keeps failing does not hold up the others.
    await wait(db, run, new Date(now.getTime() + 5 * MINUTE), run.note);
    throw error;
  }
  return true;
}

const wait = (db: Db, run: Run, dueAt: Date, note: string | null) =>
  db
    .update(followUp)
    .set({ dueAt, note, claimedAt: null })
    .where(and(eq(followUp.id, run.id), eq(followUp.state, "running")));

/** What is known about the last email of this plan. Null when it was not tracked. */
async function readingOf(db: Db, run: Run) {
  const [last] = await db
    .select({
      opens: tracking.opens,
      autoLoadedAt: tracking.autoLoadedAt,
      clickedAt: tracking.lastClickedAt,
    })
    .from(message)
    .innerJoin(tracking, eq(tracking.messageId, message.id))
    .where(
      and(
        inArray(message.threadId, run.threadIds),
        eq(message.outgoing, true),
        eq(message.away, false),
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(1);
  if (!last) return null;
  const clicked = Boolean(last.clickedAt);
  const opened = last.opens > 0 || clicked;
  // A program that loads every picture says nothing about a person.
  return { opened, clicked, sure: opened || !last.autoLoadedAt };
}

/**
 * Whether a step is meant for this case. Without tracking, "not opened" is treated as "no answer",
 * and steps for opened mail are left out. So a plan with one of each still writes exactly once.
 */
export function applies(
  { when }: Pick<FollowUpStep, "when">,
  reading: { opened: boolean; clicked: boolean } | null,
): string | null {
  if (when === "unopened" && reading?.opened) return "They had opened the email.";
  if (when === "opened" && !reading?.opened)
    return reading ? "They had not opened the email." : "The email was not tracked.";
  if (when === "clicked" && !reading?.clicked)
    return reading ? "They had not followed a link." : "The email was not tracked.";
  return null;
}

async function doStep(
  db: Db,
  run: Run,
  { model, now, signal }: Required<Pick<Deps, "now">> & Deps,
) {
  const { settings } = await getFeature(db, run.userId, "followups");
  const [box] = await db.select().from(mailbox).where(eq(mailbox.id, run.mailboxId));
  if (!box) return;
  if (box.syncState === "reconnect" || box.syncFailures >= 3) {
    // They may have answered, and this app would not know.
    await wait(
      db,
      run,
      new Date(now.getTime() + 30 * MINUTE),
      "Waits until the mailbox is connected again.",
    );
    return;
  }
  if ((await review(db, run, settings, now)) !== "go") return;
  const step = run.steps[run.step];
  if (!step) return endUnanswered(db, run, settings, now);

  const reading = await readingOf(db, run);
  const other = applies(step, reading);
  if (other) {
    await skipStep(db, run, other, now);
    return;
  }
  const [blocked] = await onNeverList(db, run.userId, run.addresses);
  if (blocked) {
    await finishRun(db, run, "blocked", {
      now,
      note: `${blocked.address} is on your never write to list.`,
    });
    return;
  }
  const hours = await hoursFor(db, run.userId, settings);
  const late = run.dueAt && now.getTime() - run.dueAt.getTime() > LATE_DAYS * DAY;
  const alone = run.mode === "send" && !late;
  if (alone && (await sentToday(db, run.userId, now, hours.timeZone)) >= settings.perDay) {
    const tomorrow = hourOn(nextDay(localDay(now, hours.timeZone)), hours.fromHour, hours.timeZone);
    await wait(
      db,
      run,
      nextMoment(tomorrow, hours),
      `Moved, because ${settings.perDay} a day is the most you chose.`,
    );
    return;
  }

  const mail = await written(db, run, step, box, reading, { model, now, signal });
  if (!mail) return;
  // An answer may have come in while the model was writing.
  if ((await review(db, run, settings, now)) !== "go") return;

  if (run.mode === "draft") {
    await putInDrafts(db, run, box, mail);
    return;
  }
  if (alone && !mail.note) {
    const to = await recipientsOf(db, run);
    const free = await carefulMoment(db, run.userId, { mailboxId: box.id, to: to.to }, now, hours);
    await sendMail(db, run, box, mail, free ?? (await afterOthers(db, run.userId, now)));
    return;
  }
  const note =
    mail.note ??
    (late && run.mode === "send" ? "Its day has long passed, so it waits for you." : null);
  const [asked] = await db
    .update(followUp)
    .set({ state: "asking", note, claimedAt: null, attempts: 0 })
    .where(and(eq(followUp.id, run.id), eq(followUp.state, "running"), eq(followUp.step, run.step)))
    .returning();
  if (asked && settings.tellWhenDue)
    await tell(db, run.userId, {
      kind: "followup",
      title: `Follow up with ${await nameOf(db, run)}?`,
      body: mail.text.replace(/\s+/g, " ").slice(0, 140),
      url: `/mail/followups/${run.id}`,
      tag: `followup-${run.id}`,
    });
}

async function nameOf(db: Db, run: Run) {
  const { to } = await recipientsOf(db, run);
  return to[0]?.name || to[0]?.address || "them";
}

async function sentToday(db: Db, userId: string, now: Date, timeZone: string) {
  const [found] = await db
    .select({ n: count() })
    .from(followUpMail)
    .innerJoin(followUp, eq(followUp.id, followUpMail.followUpId))
    .where(
      and(
        eq(followUp.userId, userId),
        eq(followUp.mode, "send"),
        inArray(followUpMail.state, ["queued", "sent"]),
        gte(followUpMail.at, hourOn(localDay(now, timeZone), 0, timeZone)),
      ),
    );
  return found?.n ?? 0;
}

async function afterOthers(db: Db, userId: string, now: Date) {
  const [last] = await db
    .select({ at: max(outgoing.sendAt) })
    .from(followUpMail)
    .innerJoin(followUp, eq(followUp.id, followUpMail.followUpId))
    .innerJoin(outgoing, eq(outgoing.id, followUpMail.outgoingId))
    .where(
      and(eq(followUp.userId, userId), gte(outgoing.sendAt, new Date(now.getTime() - APART_MS))),
    );
  return last?.at ? new Date(Math.max(now.getTime(), last.at.getTime() + APART_MS)) : now;
}

/** Everyone the last email went to. */
export async function recipientsOf(db: Db, run: Run) {
  const [last] = await db
    .select({ to: message.to, cc: message.cc, tracked: tracking.token })
    .from(message)
    .leftJoin(tracking, eq(tracking.messageId, message.id))
    .where(
      and(
        inArray(message.threadId, run.threadIds),
        eq(message.outgoing, true),
        eq(message.away, false),
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(1);
  return { to: last?.to ?? [], cc: last?.cc ?? [], tracked: Boolean(last?.tracked) };
}

type Box = typeof mailbox.$inferSelect;
type Mail = typeof followUpMail.$inferSelect;

/** The text of a step. Written once and kept, so a restart never makes a second one. */
async function written(
  db: Db,
  run: Run,
  step: FollowUpStep,
  box: Box,
  reading: { opened: boolean; clicked: boolean } | null,
  { model, now, signal }: Required<Pick<Deps, "now">> & Deps,
): Promise<Mail | null> {
  const mine = and(eq(followUpMail.followUpId, run.id), eq(followUpMail.step, run.step));
  const [before] = await db.select().from(followUpMail).where(mine);
  if (before) return before.state === "ready" ? before : null;

  // The conversation the last email is in: a step before this one may have started a new one.
  const messages = await db
    .select({
      threadId: message.threadId,
      subject: message.subject,
      from: message.from,
      to: message.to,
      sentAt: message.sentAt,
      outgoing: message.outgoing,
      text: message.text,
    })
    .from(message)
    .where(and(inArray(message.threadId, run.threadIds), eq(message.away, false)))
    .orderBy(asc(message.sentAt));
  const last = messages.findLast((m) => m.outgoing);
  if (!last) return null;
  const me = await writerFor(db, box);
  const situation = {
    to: last.to[0],
    number: run.step + 1,
    total: run.steps.length,
    opened: Boolean(reading?.opened),
    clicked: Boolean(reading?.clicked),
    firstSentAt: run.startedAt,
  };
  const facts = { subject: last.subject, to: last.to[0], me, firstSentAt: run.startedAt };
  let note: string | null = null;
  let text = "";
  if (step.write === "fixed") text = fillIn(step.text, facts);
  else if (model) {
    try {
      text = await writeFollowUp(
        model,
        { subject: last.subject, messages },
        { ...step, text: fillIn(step.text, facts) },
        me,
        situation,
        now,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      const attempts = run.attempts + 1;
      if (attempts < TRIES) {
        console.error("A follow-up was not written, will try again:", error);
        await db
          .update(followUp)
          .set({
            attempts,
            claimedAt: null,
            dueAt: new Date(now.getTime() + attempts * 5 * MINUTE),
          })
          .where(and(eq(followUp.id, run.id), eq(followUp.state, "running")));
        return null;
      }
      note = "The AI did not answer, so this is a plain text. Have a look first.";
    }
  } else if (step.write === "guided")
    note = "No AI is connected, so this is a plain text. Have a look first.";
  if (!text.trim()) text = plainFollowUp(me, situation);
  if (!note && hasGap(text)) note = "There is a gap to fill in.";
  const subject = step.subject
    ? fillIn(step.subject, facts)
    : /^re:/i.test(last.subject)
      ? last.subject
      : `Re: ${last.subject}`;
  await db
    .insert(followUpMail)
    .values({ followUpId: run.id, step: run.step, subject, text, note, at: now })
    .onConflictDoNothing();
  const [saved] = await db.select().from(followUpMail).where(mine);
  return saved?.state === "ready" ? saved : null;
}

async function saveMail(db: Db, run: Run, box: Box, mail: Mail) {
  const step = run.steps[mail.step];
  const { to, cc, tracked } = await recipientsOf(db, run);
  const { trackByDefault } = await getPreferences(db, run.userId);
  return saveDraft(db, run.userId, {
    id: mail.outgoingId,
    mailboxId: box.id,
    threadId: step?.subject ? null : (run.threadIds.at(-1) ?? run.threadId),
    to,
    cc,
    bcc: [],
    subject: mail.subject,
    html: textToHtml(mail.text) + signatureHtml(box.signature),
    track: tracked || trackByDefault,
  });
}

/** Changes a plan and its email together, only from the state it is expected in. */
async function claimStep(
  db: Db,
  run: Run,
  mail: Mail,
  from: ("running" | "asking")[],
  state: "queued" | "drafted",
  now: Date,
) {
  return db.transaction(async (tx) => {
    const [mine] = await tx
      .update(followUp)
      .set({ state, note: null, claimedAt: null, attempts: 0 })
      .where(
        and(eq(followUp.id, run.id), eq(followUp.step, mail.step), inArray(followUp.state, from)),
      )
      .returning({ id: followUp.id });
    if (!mine) return false;
    await tx
      .update(followUpMail)
      .set({ state, at: now, note: null })
      .where(eq(followUpMail.outgoingId, mail.outgoingId));
    return true;
  });
}

async function putInDrafts(db: Db, run: Run, box: Box, mail: Mail) {
  if (!(await saveMail(db, run, box, mail))) return;
  await claimStep(db, run, mail, ["running", "asking"], "drafted", new Date());
}

/**
 * Sends the email of a step. The plan is marked first. If the server stops in between, the email is
 * still a draft and the person finds it there. It never goes out twice.
 */
async function sendMail(db: Db, run: Run, box: Box, mail: Mail, sendAt?: Date) {
  if (!(await saveMail(db, run, box, mail))) return null;
  if (!(await claimStep(db, run, mail, ["running", "asking"], "queued", new Date()))) return null;
  const { undoSeconds } = await getPreferences(db, run.userId);
  const soonest = Date.now() + undoSeconds * 1000;
  return queueDraft(
    db,
    run.userId,
    mail.outgoingId,
    sendAt && sendAt.getTime() > soonest ? sendAt : undefined,
  );
}

/** The person said yes, perhaps with other words. */
export async function approve(
  db: Db,
  run: Run,
  { text, subject }: { text?: string; subject?: string } = {},
  now = new Date(),
) {
  const { settings } = await getFeature(db, run.userId, "followups");
  if (run.state !== "asking") return { state: "gone" as const };
  const checked = await review(db, run, settings, now);
  if (checked !== "go") return { state: checked };
  const mine = and(
    eq(followUpMail.followUpId, run.id),
    eq(followUpMail.step, run.step),
    eq(followUpMail.state, "ready"),
  );
  const [mail] = await db
    .update(followUpMail)
    .set({ note: null, ...(text?.trim() && { text }), ...(subject?.trim() && { subject }) })
    .where(mine)
    .returning();
  const [box] = await db.select().from(mailbox).where(eq(mailbox.id, run.mailboxId));
  const queued = mail && box && (await sendMail(db, run, box, mail));
  return queued?.sendAt
    ? { state: "sent" as const, id: queued.id, to: queued.to, sendAt: queued.sendAt }
    : { state: "gone" as const };
}

/** Looks after plans that something happened to, and after emails that left or were taken back. */
export async function catchUp(db: Db, now = new Date()) {
  const runs = await touched(db);
  for (const run of runs) {
    const { settings } = await getFeature(db, run.userId, "followups");
    if (run.state === "queued" || run.state === "drafted") {
      const [mail] = await db
        .select({ mail: followUpMail, status: outgoing.status, error: outgoing.error })
        .from(followUpMail)
        .leftJoin(outgoing, eq(outgoing.id, followUpMail.outgoingId))
        .where(and(eq(followUpMail.followUpId, run.id), eq(followUpMail.step, run.step)));
      if (mail?.status === "sent") {
        await stepSent(db, mail.mail.outgoingId, now);
        continue;
      }
      if (mail?.status === "sending") continue;
      if (!mail?.status) {
        await skipStep(db, run, "You threw this one away.", now);
        continue;
      }
      if (mail.status === "failed" || (run.state === "queued" && mail.status === "draft")) {
        // Taken back or refused. It is in Drafts, where the person can go on with it.
        await db.transaction(async (tx) => {
          const note = mail.status === "failed" ? (mail.error ?? "It was not sent.") : null;
          await tx
            .update(followUp)
            .set({ state: "drafted", note })
            .where(and(eq(followUp.id, run.id), notFinished));
          await tx
            .update(followUpMail)
            .set({ state: "drafted", at: now })
            .where(eq(followUpMail.outgoingId, mail.mail.outgoingId));
        });
      }
    }
    await review(db, run, settings, now);
  }
  return runs.length;
}

/** When a conversation is gone, so is everything about it. Finished plans are kept for a while. */
export const forgetOld = (db: Db, now = new Date()) =>
  db
    .delete(followUp)
    .where(
      and(
        eq(followUp.state, "finished"),
        lt(followUp.finishedAt, new Date(now.getTime() - 365 * DAY)),
      ),
    );
