import { type LanguageModel, streamText } from "ai";
import type { getThread } from "../mail/threads";
import { calendar } from "./clock";
import { asEmails, quote, untrusted, type Writer, writingGuide } from "./prompt";

type Thread = NonNullable<Awaited<ReturnType<typeof getThread>>>;

/** Writes a reply from a short instruction, or changes one that is already there. */
export function draftReply(
  model: LanguageModel,
  thread: Thread,
  me: Writer,
  instruction: string,
  current = "",
  now = new Date(),
) {
  return streamText({
    model,
    reasoning: "none",
    maxOutputTokens: 700,
    instructions: `You write email replies for the user. ${untrusted}
Write only the body of the reply. No subject line and no commentary.
Say only what the user asked you to say, plus ordinary politeness. Never add an opinion, preference or decision they did not give you.
${current ? "They already have a draft. Change it the way they ask and keep the rest." : ""}

${writingGuide(me)}`,
    prompt: `${calendar(now, me.timeZone)}\nSubject: ${quote(thread.subject)}\n${asEmails(thread.messages, me.timeZone)}${current ? `\n\nThe user's draft:\n${current}` : ""}\n\nWhat the user wants: ${instruction || "Answer whatever the latest email asks for."}`,
  });
}
