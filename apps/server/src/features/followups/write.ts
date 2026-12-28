import { generateText, type LanguageModel } from "ai";
import { calendar, localTime } from "../../ai/clock";
import { asEmails, quote, untrusted, type Writer, writingGuide } from "../../ai/prompt";
import type { FollowUpStep, Person } from "../../db/schema";

type Conversation = {
  subject: string;
  messages: { from: Person; sentAt: Date; outgoing: boolean; text: string }[];
};
export type Situation = {
  to: Person | undefined;
  /** This one, counted from 1, and how many there are. */
  number: number;
  total: number;
  opened: boolean;
  clicked: boolean;
  firstSentAt: Date;
};

const firstWord = (name = "") => (name.includes("@") ? "" : (name.trim().split(/\s+/)[0] ?? ""));
const bare = (subject: string) => subject.replace(/^\s*((re|fwd?|aw|sv)\s*:\s*)+/i, "").trim();

/** Puts names and dates where the person wrote {first name} and similar. Unknown words stay. */
export function fillIn(
  text: string,
  { subject, to, me, firstSentAt }: { subject: string; to?: Person; me: Writer; firstSentAt: Date },
) {
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: me.timeZone,
  }).format(firstSentAt);
  const values: Record<string, string> = {
    "first name": firstWord(to?.name) || "there",
    name: to?.name || to?.address || "there",
    address: to?.address ?? "",
    subject: bare(subject),
    date: day,
    "my name": me.name,
    "my first name": firstWord(me.name) || me.name,
  };
  return text.replace(/\{\s*([a-z ]+?)\s*\}/gi, (whole, key: string) => {
    return values[key.toLowerCase().replace(/\s+/g, " ")] ?? whole;
  });
}

/** Good enough to send as it is, for when there is no model or it does not answer. */
export function plainFollowUp(me: Writer, { to, number, total }: Situation) {
  const name = firstWord(to?.name) || "there";
  const mine = me.signature?.trim() ? "" : `\n\n${firstWord(me.name) || me.name}`;
  const says =
    number === 1
      ? "Just checking in on my email below. Is there anything you need from me?"
      : number < total
        ? "I wanted to bring this up once more, in case it got lost. A short answer is enough."
        : "I won't keep writing about this. If it suits you later, just answer here.";
  return `Hi ${name},\n\n${says}${mine}`;
}

const plainDashes = (text: string) => text.replace(/\s*\u2014\s*/g, ", ");
/** A place the model left open for the person, like [time]. */
export const hasGap = (text: string) => /\[[^\][\n]{1,80}\]/.test(text);

/** Writes one follow-up. The person's instruction is theirs, everything in the emails is not. */
export async function writeFollowUp(
  model: LanguageModel,
  conversation: Conversation,
  step: FollowUpStep,
  me: Writer,
  situation: Situation,
  now: Date,
  signal?: AbortSignal,
) {
  const { number, total, opened, clicked } = situation;
  const known = clicked
    ? "They opened it and followed a link. Do not say that you know this."
    : opened
      ? "They seem to have opened it. Do not say that you know this."
      : "";
  const { text } = await generateText({
    model,
    reasoning: "none",
    maxOutputTokens: 500,
    abortSignal: signal,
    instructions: [
      `The user wrote the last email in this conversation and has had no answer. Write follow-up ${number} of ${total}. ${step.subject ? "It starts a new conversation with a new subject, so it has to make sense without the earlier emails." : "It goes in the same conversation, so do not repeat what was said."}`,
      step.write === "guided"
        ? `The user wants this: ${step.text}`
        : "Name what they are waiting for and make it easy to answer. Two or three friendly sentences.",
      "Always start with a greeting and end with a sign-off.",
      "Say it in other words than the emails before. Never blame them for not answering. Only the body, no subject line.",
      known,
      untrusted,
      writingGuide(me),
    ]
      .filter(Boolean)
      .join("\n\n"),
    prompt: `${calendar(now, me.timeZone)}\nFirst email sent: ${localTime(situation.firstSentAt, me.timeZone)}\nSubject: ${quote(conversation.subject)}\n${asEmails(conversation.messages, me.timeZone)}`,
  });
  return plainDashes(text.trim()).replace(/^subject:[^\n]*\n+/i, "");
}
