import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { localTime } from "../../ai/clock";
import type { Db } from "../../db";
import { awayTold, awayWaiting, mailbox, message, thread } from "../../db/schema";
import { ownedBy } from "../../mail/access";
import { signatureHtml, textToHtml } from "../../mail/html";
import { lockMailbox } from "../../mail/incoming";
import { replyTo } from "../../mail/outbox";
import { getPreferences } from "../../mail/preferences";
import { type MailProvider, providerFor } from "../../mail/providers";
import { type FeatureSettings, getFeature, updateFeature, usersWith } from "../settings";

const DAY = 86_400_000;
type Settings = Pick<FeatureSettings<"away">, "from" | "until">;

/**
 * Whether today is one of the days, on the person's own clock. Without any day nothing is sent, so
 * trying the switch never tells everyone that they are away.
 */
export function isAway({ from, until }: Settings, timeZone: string, now = new Date()) {
  if (!from && !until) return "choose" as const;
  const today = localTime(now, timeZone).slice(0, 10);
  if (until && today > until) return "over" as const;
  return from && today < from ? ("later" as const) : ("now" as const);
}

/** Mail that nobody reads, however it is marked. */
const nobody =
  /(^|[-_.+])(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer(-daemon)?|postmaster|bounces?|notifications?|notify|alerts?|updates?|news(letters?)?|automated|system|robot)[-_.+@]/i;

/** Answers the next email that came while someone is away. Returns false when none waits. */
export async function answerNext(
  db: Db,
  providers: (box: typeof mailbox.$inferSelect) => MailProvider = providerFor,
  now = new Date(),
) {
  const next = db
    .select({ id: awayWaiting.threadId })
    .from(awayWaiting)
    .orderBy(asc(awayWaiting.createdAt))
    .limit(1)
    .for("update", { skipLocked: true });
  // Taken off the list first. One answer too few is better than the same one twice.
  const [taken] = await db
    .delete(awayWaiting)
    .where(inArray(awayWaiting.threadId, next))
    .returning();
  if (!taken) return false;
  const [found] = await db
    .select({ thread, box: mailbox })
    .from(thread)
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(eq(thread.id, taken.threadId));
  if (!found) return true;
  const { box } = found;
  const { on, settings } = await getFeature(db, box.userId, "away");
  const { timeZone } = await getPreferences(db, box.userId);
  if (!on || !settings.text || isAway(settings, timeZone, now) !== "now") return true;
  if (settings.mailboxIds && !settings.mailboxIds.includes(box.id)) return true;

  const [last] = await db
    .select()
    .from(message)
    .where(and(eq(message.threadId, found.thread.id), eq(message.away, false)))
    .orderBy(desc(message.sentAt))
    .limit(1);
  const address = last?.from.address.toLowerCase() ?? "";
  const mine = box.address.toLowerCase();
  const toMe = [...(last?.to ?? []), ...(last?.cc ?? [])].some(
    (p) => p.address.toLowerCase() === mine,
  );
  const person =
    last &&
    !last.outgoing &&
    !last.automated &&
    !last.unsubscribeUrl &&
    !nobody.test(address) &&
    address.includes("@") &&
    address !== mine;
  // After a longer break of this server, nobody waits for that answer any more.
  if (!person || !toMe || last.sentAt.getTime() < now.getTime() - 2 * DAY) return true;
  if (settings.onlyKnown && !(await wroteTo(db, box.userId, address))) return true;
  const [told] = await db
    .insert(awayTold)
    .values({ mailboxId: box.id, address, at: now })
    .onConflictDoUpdate({
      target: [awayTold.mailboxId, awayTold.address],
      set: { at: now },
      setWhere: lt(awayTold.at, new Date(now.getTime() - settings.every * DAY)),
    })
    .returning();
  if (!told) return true;

  const { subject } = found.thread;
  const mail = {
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    html: textToHtml(settings.text) + signatureHtml(box.signature),
    text: [settings.text, box.signature.trim()].filter(Boolean).join("\n\n"),
  };
  const from = { name: box.name, address: box.address };
  try {
    const receipt = await providers(box).send({
      ...mail,
      from,
      to: [last.from],
      cc: [],
      bcc: [],
      // Tells other programs that no person wrote this, so two of them never answer each other.
      headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" },
      reply: await replyTo(db, found.thread.id),
    });
    await db.transaction(async (tx) => {
      await lockMailbox(tx, box.id);
      await tx
        .insert(message)
        .values({
          ...mail,
          threadId: found.thread.id,
          from,
          to: [last.from],
          sentAt: now,
          outgoing: true,
          automated: true,
          away: true,
          externalId: receipt?.messageId ?? null,
          rfcId: receipt?.rfcId ?? null,
          remoteLabels: receipt?.labels ?? [],
        })
        .onConflictDoUpdate({
          target: [message.threadId, message.externalId],
          set: { away: true, automated: true },
        });
      await tx
        .update(thread)
        .set({
          messageCount: sql`(select count(*)::int from message m where m.thread_id = ${found.thread.id})`,
        })
        .where(eq(thread.id, found.thread.id));
    });
  } catch (error) {
    console.error("The answer that someone is away was not sent:", error);
  }
  return true;
}

async function wroteTo(db: Db, userId: string, address: string) {
  const [found] = await db
    .select({ id: message.id })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        ownedBy(db, userId, thread.mailboxId),
        eq(message.outgoing, true),
        eq(message.away, false),
        sql`exists (select 1 from jsonb_array_elements(${message.to} || ${message.cc}) p
          where lower(p.value ->> 'address') = ${address})`,
      ),
    )
    .limit(1);
  return Boolean(found);
}

/** Turns itself off after the last day, so nobody hears about a trip that is long over. */
export async function endAway(db: Db, now = new Date()) {
  for (const { userId, settings } of await usersWith(db, "away")) {
    const { timeZone } = await getPreferences(db, userId);
    if (isAway(settings, timeZone, now) === "over")
      await updateFeature(db, userId, "away", { on: false, settings: { from: null, until: null } });
  }
  await db.delete(awayTold).where(lt(awayTold.at, new Date(now.getTime() - 60 * DAY)));
}
