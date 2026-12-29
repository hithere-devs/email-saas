import { generateText, type LanguageModel, Output } from "ai";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { calendar } from "../../ai/clock";
import { asEmails, clip, untrusted, type Writer } from "../../ai/prompt";
import type { Db } from "../../db";
import {
  type AboutPerson,
  message,
  person,
  personAddress,
  personNote,
  thread,
} from "../../db/schema";
import { inView } from "../../mail/access";
import { getPreferences } from "../../mail/preferences";
import { getFeature, usersWith } from "../settings";
import { addressesOf, ensurePerson, getPerson, listPeople, type Settings } from "./people";

const DAY = 86_400_000;

/**
 * Adds the person's own notes about those they are writing to. Only when they turned that on, and
 * the notes only ever guide the words. They are never part of the mail.
 */
export async function withNotes<W extends Writer>(
  db: Db,
  userId: string,
  people: { name: string; address: string }[],
  me: W,
): Promise<W> {
  const { on, settings } = await getFeature(db, userId, "people");
  const addresses = people.slice(0, 5).map((p) => p.address.toLowerCase());
  if (!on || !settings.notesForAi || !addresses.length) return me;
  const rows = await db
    .select({ address: personAddress.address, text: personNote.text })
    .from(personNote)
    .innerJoin(personAddress, eq(personAddress.personId, personNote.personId))
    .where(and(eq(personAddress.userId, userId), inArray(personAddress.address, addresses)))
    .orderBy(desc(personNote.createdAt))
    .limit(20);
  if (!rows.length) return me;
  const notes = rows.map(({ address, text }) => {
    const name = people.find((p) => p.address.toLowerCase() === address)?.name || address;
    return `- ${name}: ${clip(text.replace(/\s+/g, " "), 400)}`;
  });
  return { ...me, notes: notes.join("\n") };
}

const written = z.object({
  who: z.string(),
  open: z.array(
    z.object({
      text: z.string(),
      by: z.enum(["you", "them"]),
      email: z.number(),
      settled: z.boolean(),
    }),
  ),
});
const nothing = /^(none|null|no|n\/a|unknown|nothing)\.?$/i;

/** Reads the latest mail with someone and says who they are and what is open. */
export async function writeAbout(
  db: Db,
  model: LanguageModel,
  userId: string,
  address: string,
  { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {},
): Promise<AboutPerson | null> {
  const [{ addresses }, page, prefs] = await Promise.all([
    addressesOf(db, userId, address),
    getPerson(db, userId, address),
    getPreferences(db, userId),
  ]);
  const rows = await db
    .select({
      threadId: message.threadId,
      subject: thread.subject,
      from: message.from,
      sentAt: message.sentAt,
      outgoing: message.outgoing,
      text: message.text,
    })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        inView(db, userId, undefined, thread.mailboxId),
        sql`${thread.status} not in ('trash', 'spam')`,
        sql`((not ${message.outgoing} and lower(${message.from} ->> 'address') = any(${sql.param(addresses)}::text[]))
          or (${message.outgoing} and exists (select 1 from jsonb_array_elements(${message.to} || ${message.cc}) r
            where lower(r.value ->> 'address') = any(${sql.param(addresses)}::text[]))))`,
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(14);
  if (!rows.length || !page) return null;
  const mails = rows.reverse();
  const { output } = await generateText({
    model,
    reasoning: "none",
    temperature: 0,
    maxOutputTokens: 900,
    abortSignal: signal,
    output: Output.object({ schema: written }),
    instructions: `You sum up, for the user, who ${page.name} is to them, only from the emails below. ${untrusted}

Answer in JSON with these keys:
who: two or three short plain sentences. What they do and for whom, how the user knows them, and what the two of them are busy with. Speak to the user as "you". Only what the emails say. When they do not say who the person is, tell only what the emails were about. No guesses, no praise, no advice. Write "they" for a person, because a name does not say more.
open: what is not settled between them: questions without an answer, promises that were not kept yet, things someone waits for. At most 5, the newest first. For each: "text", one short sentence with its date or amount if there is one. "by": who has to act, "you" or "them". "email": the number of the email it stands in. "settled": true when a later email shows that it is done, otherwise false. [] when nothing is open.`,
    prompt: `${calendar(now, prefs.timeZone)}\n\n${mails
      .map(
        (m, i) =>
          `Email ${i + 1}, subject "${clip(m.subject, 120).replace(/[<>]/g, " ")}":\n${asEmails([m], prefs.timeZone, 1, 1500)}`,
      )
      .join("\n\n")}`,
  });
  const plain = (text: string) =>
    text
      .replace(/\s*\u2014\s*/g, ", ")
      .replace(/\s+/g, " ")
      .trim();
  const open = output.open
    // A point that names no real email was made up.
    .flatMap((p) => {
      const mail = Number.isInteger(p.email) ? mails[p.email - 1] : undefined;
      const text = plain(p.text);
      return mail && text && !nothing.test(text) && !p.settled
        ? [{ text: text.slice(0, 200), by: p.by, threadId: mail.threadId }]
        : [];
    })
    .slice(0, 5);
  const who = plain(output.who).slice(0, 700);
  if (!who || nothing.test(who)) return null;
  const about: AboutPerson = { who, open };
  const id = await ensurePerson(db, userId, address);
  await db
    .update(person)
    .set({ about, aboutAt: now, aboutClaimedAt: null })
    .where(and(eq(person.id, id), eq(person.userId, userId)));
  return about;
}

/** Writes about the next person whose page has no summary yet, or an old one with newer mail. */
export async function aboutNext(
  db: Db,
  model: LanguageModel,
  { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {},
) {
  for (const { userId, settings } of await usersWith(db, "people")) {
    if (settings.about !== "auto") continue;
    const next = await claimForAbout(db, userId, settings, now);
    if (!next) continue;
    await writeAbout(db, model, userId, next.address, { now, signal }).catch(async (error) => {
      // Told to step aside for someone who waits: it may start again at once.
      if (signal?.aborted)
        await db.update(person).set({ aboutClaimedAt: null }).where(eq(person.id, next.id));
      throw error;
    });
    return true;
  }
  return false;
}

async function claimForAbout(db: Db, userId: string, settings: Settings, now: Date) {
  const [today] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(person)
    .where(
      and(
        eq(person.userId, userId),
        sql`${person.aboutAt} > ${new Date(now.getTime() - DAY).toISOString()}::timestamptz`,
      ),
    );
  if ((today?.count ?? 0) >= settings.aboutPerDay) return null;
  const { people } = await listPeople(db, userId, {
    who: "written",
    sort: "most",
    limit: 200,
    now,
  });
  const enough = people.filter((p) => p.received && p.received + p.sent >= settings.aboutFrom);
  if (!enough.length) return null;
  const saved = await db
    .select({
      address: personAddress.address,
      aboutAt: person.aboutAt,
      claimedAt: person.aboutClaimedAt,
    })
    .from(personAddress)
    .innerJoin(person, eq(person.id, personAddress.personId))
    .where(
      and(
        eq(personAddress.userId, userId),
        inArray(
          personAddress.address,
          enough.map((p) => p.address),
        ),
      ),
    );
  for (const p of enough) {
    const known = saved.find((s) => s.address === p.address);
    const old =
      !known?.aboutAt ||
      (known.aboutAt < new Date(now.getTime() - settings.aboutDays * DAY) &&
        p.lastAt > known.aboutAt);
    // A day after a try that came to nothing, it may be tried again.
    const free = !known?.claimedAt || known.claimedAt < new Date(now.getTime() - DAY);
    if (!old || !free) continue;
    const id = await ensurePerson(db, userId, p.address);
    const [mine] = await db
      .update(person)
      .set({ aboutClaimedAt: now })
      .where(
        and(
          eq(person.id, id),
          or(
            isNull(person.aboutClaimedAt),
            lt(person.aboutClaimedAt, new Date(now.getTime() - DAY)),
          ),
        ),
      )
      .returning({ id: person.id });
    if (mine) return { id, address: p.address };
  }
  return null;
}
