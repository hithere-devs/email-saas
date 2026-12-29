import { generateText, type LanguageModel } from "ai";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "../db";
import { lesson, lessons, mailbox, preferences } from "../db/schema";
import { htmlToText } from "../mail/html";
import { clip, quote, untrusted } from "./prompt";

/*
 * When someone changes a text that was written for them, that says more about how they write than any
 * description. This keeps the changes for a while, and turns them into a few short rules.
 */

const DAY = 86_400_000;
const ENOUGH = 3;

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
/** How much two texts share, from 0 to 1, by pairs of words. */
export function likeness(a: string, b: string) {
  const pairs = (text: string) => {
    const list = words(text);
    return list.length < 2 ? list : list.slice(1).map((w, i) => `${list[i]} ${w}`);
  };
  const [x, y] = [pairs(a), pairs(b)];
  if (!x.length || !y.length) return 0;
  const left = new Map<string, number>();
  for (const pair of x) left.set(pair, (left.get(pair) ?? 0) + 1);
  let same = 0;
  for (const pair of y) {
    const n = left.get(pair) ?? 0;
    if (n > 0) {
      same++;
      left.set(pair, n - 1);
    }
  }
  return (2 * same) / (x.length + y.length);
}

/** The text of an email without the signature that was added by itself. */
export const bodyOf = (html: string) =>
  htmlToText(html.replace(/<div data-signature[^>]*>[\s\S]*?<\/div>/gi, ""));

/** Notes a change that someone made before sending. Texts with nothing in common teach nothing. */
export async function noteEdit(
  db: Db,
  { userId, mailboxId, before, after }: Omit<typeof lesson.$inferInsert, "id" | "learned">,
) {
  const [a, b] = [before.trim(), after.trim()];
  // The way back from HTML can change where lines break, and nothing else.
  const flat = (text: string) => text.replace(/\s+/g, " ");
  if (flat(a) === flat(b)) return;
  if (!b || likeness(a, b) < 0.15) return;
  const [prefs] = await db
    .select({ learn: preferences.learnEdits })
    .from(preferences)
    .where(eq(preferences.userId, userId));
  if (prefs?.learn === false) return;
  await db
    .insert(lesson)
    .values({ userId, mailboxId, before: clip(a, 4000), after: clip(b, 4000) });
}

/** The ready answer someone started from, when they changed one. */
export const closest = (choices: string[], text: string) =>
  choices
    .map((choice) => ({ choice, score: likeness(choice, text) }))
    .sort((a, b) => b.score - a.score)
    .find(({ score }) => score >= 0.15)?.choice ?? null;

export async function lessonsFor(db: Db, userId: string, mailboxIds: string[]) {
  if (!mailboxIds.length) return new Map<string, string>();
  const rows = await db
    .select()
    .from(lessons)
    .where(and(eq(lessons.userId, userId), inArray(lessons.mailboxId, mailboxIds)));
  return new Map(rows.filter((r) => r.text.trim()).map((r) => [r.mailboxId, r.text]));
}
export async function saveLessons(db: Db, userId: string, mailboxId: string, text: string) {
  const values = { text: text.trim().slice(0, 1500), updatedAt: new Date() };
  await db
    .insert(lessons)
    .values({ userId, mailboxId, ...values })
    .onConflictDoUpdate({ target: [lessons.mailboxId, lessons.userId], set: values });
}

/** Looks at new changes once there are a few. Returns false when there is nothing to learn. */
export async function learnFromEdits(db: Db, model: LanguageModel, signal?: AbortSignal) {
  const [due] = await db
    .select({ userId: lesson.userId, mailboxId: lesson.mailboxId, name: mailbox.name })
    .from(lesson)
    .innerJoin(mailbox, eq(mailbox.id, lesson.mailboxId))
    .where(eq(lesson.learned, false))
    .groupBy(lesson.userId, lesson.mailboxId, mailbox.name)
    .having(sql`count(*) >= ${ENOUGH}`)
    .limit(1);
  if (!due) return false;
  const here = and(eq(lesson.userId, due.userId), eq(lesson.mailboxId, due.mailboxId));
  const changes = await db
    .select()
    .from(lesson)
    .where(here)
    .orderBy(desc(lesson.createdAt))
    .limit(12);
  const fresh = changes.filter((c) => !c.learned).map((c) => c.id);
  // Marked before asking, so a model that fails is not asked again every second.
  await db
    .update(lesson)
    .set({ learned: true })
    .where(and(here, eq(lesson.learned, false)));
  const before = (await lessonsFor(db, due.userId, [due.mailboxId])).get(due.mailboxId);
  let text: string;
  try {
    ({ text } = await generateText({
      model,
      reasoning: "none",
      temperature: 0,
      maxOutputTokens: 300,
      abortSignal: signal,
      instructions: `Someone writes emails for ${due.name}, who then changes them before they are sent. Work out what ${due.name} keeps changing, so the next email is right at once.

Write at most 6 short rules for the writer, one on each line, starting with a verb, like "Leave out the greeting in short answers". Only what shows in at least two of the changes, or is already in the rules so far. Only about how to write: tone, length, greeting, sign-off, words, what to leave out. Never names, facts, numbers or subjects from the emails. When there is no pattern, repeat the rules so far, or write NONE. ${untrusted}`,
      prompt: `Rules so far:\n${before || "none"}\n\n${changes
        .map(
          (c, i) =>
            `<email change="${i + 1}" version="written">\n${quote(clip(c.before, 1000))}\n</email>\n<email change="${i + 1}" version="sent">\n${quote(clip(c.after, 1000))}\n</email>`,
        )
        .join("\n\n")}`,
    }));
  } catch (error) {
    if (signal?.aborted)
      await db.update(lesson).set({ learned: false }).where(inArray(lesson.id, fresh));
    throw error;
  }
  const rules = text
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
        .replace(/\s*\u2014\s*/g, ", ")
        .trim(),
    )
    .filter((line) => line && !/^none\.?$/i.test(line) && line.length < 200)
    .slice(0, 6);
  if (rules.length) await saveLessons(db, due.userId, due.mailboxId, rules.join("\n"));
  return true;
}

/** The changes themselves hold parts of emails, so they do not stay. */
export const forgetEdits = (db: Db, now = new Date()) =>
  db.delete(lesson).where(lt(lesson.createdAt, new Date(now.getTime() - 60 * DAY)));
