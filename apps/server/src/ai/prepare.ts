import { generateText, type LanguageModel, Output } from "ai";
import { z } from "zod";
import type { Choice, Person, RuleAction } from "../db/schema";
import { calendar, fromLocal, matchWeekday } from "./clock";
import { asEmails, clip, quote, untrusted, type Writer, writingGuide } from "./prompt";

type Mail = {
  from: Person;
  sentAt: Date;
  outgoing: boolean;
  text: string;
  files?: { name: string; text: string }[];
};
type Conversation = { subject: string; messages: Mail[] };

/** The reason comes first, so the model thinks about exceptions before it decides. */
const judged = z.object({ number: z.number(), why: z.string(), applies: z.boolean() });
const howToJudge =
  'Give "number", then "why" in at most 12 words, then "applies". Check exceptions such as "unless", "except" and "only if" first: when the exception is true, "applies" is false.';

const prepared = z.object({
  lane: z.enum(["reply", "waiting", "read", "rest"]),
  ask: z.string().nullable(),
  summary: z.string(),
  dueSaid: z.string().nullable(),
  dueAt: z.string().nullable(),
  choices: z.array(
    z.object({ label: z.string(), clash: z.string().nullable(), reply: z.string() }),
  ),
  // Optional, so a model that leaves it out does not cost the whole answer.
  notice: z.string().nullish(),
  noticeUntil: z.string().nullish(),
  rules: z.array(judged),
});

// Written out in the prompt because many local models never see descriptions inside a JSON schema.
const guide = `Answer in JSON with these keys:

lane: who has to act next.
- "reply": the user does. A person asks them a question, wants a decision, or needs something done, and it still matters today. Also when the user's own latest email promises to do something they have not done yet.
- "waiting": someone else does. The latest email is written by the user and asks another person for something.
- "read": nobody. Personal mail and notes worth knowing.
- "rest": nobody. Newsletters, digests, promotions, marketing.
Two kinds of email are always "read", even when they ask something:
1. Automatic notices: sign-in and security alerts ("Was this you?"), codes, receipts, bookings, shipping, statements, calendar invitations and reminders. Buttons and set phrases added by such a system, like "Going? Yes No Maybe", are not a request from a person.
2. Requests whose moment has passed. Compare the dates in the email, and the day it was sent, with Now: the meeting is over, the offer has ended, the code has expired.

ask: for "reply", what the user must do, as a short instruction of at most 9 words that starts with a verb and names the decision itself, like "Approve the $10,500 budget" or "Pick a date for the team dinner". Never just "Reply to" someone. For "waiting", who and what, like "Waiting on Nadia for the draft". Otherwise null.
summary: one or two plain sentences with the key facts. Speak to the user as "you".
dueSaid: the exact words that give the deadline or promised time, like "by Thursday 5pm", or null if there is none.
dueAt: that time, as YYYY-MM-DDTHH:MM, or YYYY-MM-DD when no time is given. Look weekdays up in the calendar. Null if dueSaid is null.
choices: only for "reply" when someone is waiting for an answer, otherwise []. Two or three different decisions the user could make, most likely first. "label" is the decision in at most 4 words, like "Approve it". "clash": compare it with each fact about the user first. If it goes against one, say which, like "away 3 to 9 May". Otherwise null. "reply" is the complete email that carries it out, with greeting and sign-off.
notice: only for "read" mail that would cost the user money, safety or a plan if they missed it: a failed payment, a bill that is due, a sign-in they may not know about, a changed or cancelled booking, a trip that is coming up, a delivery that needs them at home. The key fact in at most 12 words, like "Card payment to Lumen failed, retry by Friday". Never for newsletters, offers, receipts or routine updates. Otherwise null.
noticeUntil: the date it matters until, in the same form as dueAt, or null.
rules: one entry for each of the user's rules that could be about this conversation, otherwise []. ${howToJudge}`;

/** Reads a conversation the way an assistant would: what it wants, by when, and possible answers. */
export async function prepareConversation(
  model: LanguageModel,
  conversation: Conversation,
  me: Writer,
  rules: string[] = [],
  now = new Date(),
  signal?: AbortSignal,
) {
  const { output } = await generateText({
    model,
    reasoning: "none",
    temperature: 0,
    maxOutputTokens: 1500,
    abortSignal: signal,
    output: Output.object({ schema: prepared }),
    instructions: [
      `You prepare email for ${me.name} <${me.address}>, called "the user". ${untrusted}`,
      guide,
      `For the replies:\n${writingGuide(me)}`,
      rules.length > 0 &&
        `The user's rules:\n${rules.map((text, i) => `${i + 1}. ${text}`).join("\n")}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    prompt: `${calendar(now, me.timeZone)}\nSubject: ${quote(conversation.subject)}\n${asEmails(conversation.messages, me.timeZone)}${me.about ? `\n\nBefore you answer, check every choice against what the user told you about themselves, and fill in "clash" where it conflicts:\n${me.about}` : ""}`,
  });
  const sentAt = conversation.messages.at(-1)?.sentAt ?? now;
  return tidyPrepared(output, { ruleCount: rules.length, timeZone: me.timeZone, sentAt });
}

/** Most people do not type long dashes, so a reply with them reads as written by a machine. */
const plainDashes = (text: string) => text.replace(/\s*\u2014\s*/g, ", ");

const nothing = /^(none|null|no|n\/a)\.?$/i;
const applying = (list: z.infer<typeof judged>[], count: number) =>
  [...new Set(list.filter((j) => j.applies).map((j) => j.number))].filter(
    (n) => Number.isInteger(n) && n > 0 && n <= count,
  );

function tidyNotice(
  { notice, noticeUntil }: Pick<z.infer<typeof prepared>, "notice" | "noticeUntil">,
  timeZone: string,
  sentAt: Date,
) {
  const text = notice?.trim() ?? "";
  if (!text || nothing.test(text)) return { notice: null, noticeUntil: null };
  const until = noticeUntil ? fromLocal(noticeUntil, timeZone) : null;
  return {
    notice: plainDashes(text).slice(0, 140),
    // Some models give the day of the mail itself, which is no end date.
    noticeUntil: until && until.getTime() - sentAt.getTime() > 12 * 3_600_000 ? until : null,
  };
}

/** Models do not always follow the format to the letter. */
export function tidyPrepared(
  raw: z.infer<typeof prepared>,
  {
    ruleCount = 0,
    timeZone = "UTC",
    sentAt = new Date(),
  }: { ruleCount?: number; timeZone?: string; sentAt?: Date } = {},
) {
  const acts = raw.lane === "reply" || raw.lane === "waiting";
  const due = acts && raw.dueAt ? fromLocal(raw.dueAt, timeZone) : null;
  const wanted = raw.ask?.trim() ?? "";
  const labels = new Set<string>();
  const choices: Choice[] = [];
  for (const { label, clash, reply } of raw.lane === "reply" ? raw.choices : []) {
    const name = label.trim().slice(0, 40);
    const text = plainDashes(reply.trim());
    if (clash?.trim() && !nothing.test(clash.trim())) continue;
    if (!name || !text || labels.has(name.toLowerCase()) || choices.length === 3) continue;
    labels.add(name.toLowerCase());
    choices.push({ label: name, text });
  }
  return {
    lane: raw.lane,
    ask: acts && wanted && !nothing.test(wanted) ? wanted.slice(0, 90) : null,
    summary: raw.summary.trim(),
    dueAt: due && matchWeekday(due, raw.dueSaid ?? "", sentAt, timeZone),
    choices,
    ...tidyNotice(raw, timeZone, sentAt),
    rules: applying(raw.rules, ruleCount),
  };
}

export async function writeNudge(
  model: LanguageModel,
  conversation: Conversation,
  me: Writer,
  now = new Date(),
  signal?: AbortSignal,
) {
  const { text } = await generateText({
    model,
    reasoning: "none",
    maxOutputTokens: 300,
    abortSignal: signal,
    instructions: `The user wrote the last email in this conversation and has had no answer. Write a short, friendly follow-up that names what they are waiting for and makes it easy to answer. Two or three sentences plus greeting and sign-off. Only the body. ${untrusted}\n\n${writingGuide(me)}`,
    prompt: `${calendar(now, me.timeZone)}\nSubject: ${quote(conversation.subject)}\n${asEmails(conversation.messages, me.timeZone)}`,
  });
  return plainDashes(text.trim());
}

/** Describes how someone writes, from mail they sent. */
export async function learnStyle(
  model: LanguageModel,
  name: string,
  sent: string[],
  signal?: AbortSignal,
) {
  const { text } = await generateText({
    model,
    reasoning: "none",
    maxOutputTokens: 250,
    abortSignal: signal,
    instructions: `Describe how ${name} writes email, so someone else could write in the same way. Cover greeting, sign-off, length, formality and habits, and how it changes between work and family if you can tell. At most 5 short plain sentences starting with "You". Describe the style only: no names, facts or subjects from the emails. ${untrusted}`,
    prompt: sent.map((mail) => `<email>\n${quote(clip(mail, 1200))}\n</email>`).join("\n"),
  });
  return text.trim().slice(0, 1200);
}

const compiled = z.object({
  understood: z.boolean(),
  problem: z.string().nullable(),
  sender: z.string().nullable(),
  markDone: z.boolean(),
  lane: z.enum(["reply", "waiting", "read", "rest"]).nullable(),
  star: z.boolean(),
  label: z.string().nullable(),
});

export class RuleProblem extends Error {}

/** Turns "archive build failures" into something that can run. */
export async function compileRule(model: LanguageModel, text: string, senders: Person[]) {
  const { output } = await generateText({
    model,
    reasoning: "none",
    temperature: 0,
    output: Output.object({ schema: compiled }),
    instructions: `The user describes a rule for their email. Say what it does, in JSON with these keys:

understood: true if it names any kind of mail, such as receipts, invoices or build notices, and something to do with it. Conditions about what an email says are fine, like "unless something failed". Every email will be read and judged later, so never ask how to recognise it. When several senders below fit a name, the rule is about all of them: understood is true and sender is null.
problem: null when understood, otherwise one short plain sentence that says what is missing.
sender: when the rule is simply about everything from one person or company in the list below, their address. Null when there is any other condition, or when it is about a kind of mail.
markDone: true for archive, hide, skip, clear, get rid of, or mark done.
lane: "reply", "waiting", "read" or "rest", only if the user says that mail should move there. Marking done is not moving. Otherwise null. Newsletters and unimportant mail go to "rest".
star: true if it should be starred, flagged or marked important.
label: a label to add, or null.

Rules cannot send, reply, forward or delete. If the user asks for that, understood is false and problem says so.

Senders:
${senders.map((s) => `${s.name} <${s.address}>`).join("\n")}`,
    prompt: text,
  });
  // Asked for a label, a model may move the mail as well. Then only a lane that was named counts.
  const more = output.markDone || output.star || output.label?.trim();
  const lane = output.lane && (!more || words(text).includes(output.lane)) ? output.lane : null;
  const action: RuleAction = {
    ...(output.markDone && { status: "done" as const }),
    ...(lane && { lane }),
    ...(output.star && { starred: true as const }),
    ...(output.label?.trim() && { label: output.label.trim().slice(0, 40) }),
  };
  if (!output.understood || !Object.keys(action).length)
    throw new RuleProblem(
      output.problem?.trim() || "Say which mail this is about and what should happen to it.",
    );
  return { text, fromAddress: ruleSender(text, output.sender, senders), action };
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/**
 * The one sender a rule is about, when that is all it says. A model may see a sender in words that
 * only sound alike, such as The Weekly Build in "build notices", or forget what follows "unless".
 * With two addresses of one person, a rule for the first would miss the second. Without a sender,
 * every email is read and held against the words of the rule, which is always right.
 */
export function ruleSender(text: string, said: string | null, senders: Person[]) {
  const known = senders.find((s) => said?.toLowerCase().includes(s.address.toLowerCase()));
  if (!known) return null;
  const inRule = words(text);
  if (inRule.some((w) => ["unless", "except", "only", "if", "when", "but", "without"].includes(w)))
    return null;
  if (text.toLowerCase().includes(known.address.toLowerCase())) return known.address;
  const named = senders.filter(({ name, address }) => {
    const [first] = words(name).filter((w) => !["the", "a", "an", "team"].includes(w));
    const place = address.toLowerCase().split("@")[1]?.split(".").at(-2);
    return [first, place].some((word) => word && inRule.includes(word));
  });
  return named.length === 1 && named[0] === known ? known.address : null;
}

export async function matchRule(
  model: LanguageModel,
  text: string,
  mails: { from: Person; subject: string; gist: string }[],
) {
  if (!mails.length) return [];
  const { output } = await generateText({
    model,
    reasoning: "none",
    temperature: 0,
    output: Output.object({ schema: z.object({ emails: z.array(judged) }) }),
    instructions: `Which emails does this rule cover? Rule: "${text}". Answer in JSON with "emails": one entry for each email the rule could be about, [] if none. ${howToJudge} ${untrusted}`,
    prompt: mails
      .map(
        (m, i) =>
          `<email number="${i + 1}" from="${quote(m.from.name)}" subject="${quote(m.subject)}">${quote(clip(m.gist, 200))}</email>`,
      )
      .join("\n"),
  });
  return applying(output.emails, mails.length).map((n) => n - 1);
}

/** Fills in a new message from one line, like "ask Omar for the March numbers". */
export async function composeMessage(
  model: LanguageModel,
  instruction: string,
  me: Writer,
  contacts: Person[],
  now = new Date(),
) {
  const { output } = await generateText({
    model,
    reasoning: "none",
    maxOutputTokens: 900,
    output: Output.object({
      schema: z.object({ to: z.array(z.string()), subject: z.string(), body: z.string() }),
    }),
    instructions: `The user describes an email they want to send. Write it, in JSON with these keys:
to: addresses of the people it is for, chosen only from the contacts below or written in the request. [] if unclear.
subject: at most 8 words.
body: the complete email with greeting and sign-off.

${writingGuide(me)}

Contacts:
${contacts.map((c) => `${c.name} <${c.address}>`).join("\n")}`,
    prompt: `${calendar(now, me.timeZone)}\n${instruction}`,
  });
  // Addresses must come from the user or their contacts, never from the model's imagination.
  const to = output.to.flatMap((raw) => {
    const address = (raw.match(/[^\s<>]+@[^\s<>]+/)?.[0] ?? "").toLowerCase();
    const known = contacts.find((c) => c.address.toLowerCase() === address);
    if (known) return [known];
    return address && instruction.toLowerCase().includes(address) ? [{ name: "", address }] : [];
  });
  return { to, subject: output.subject.trim(), text: plainDashes(output.body.trim()) };
}
