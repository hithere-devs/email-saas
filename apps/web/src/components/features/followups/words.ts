import { coming, plural } from "@/lib/format";
import type { FollowUpRow } from "./use-followups";

export type Step = FollowUpRow["steps"][number];
export type Mode = FollowUpRow["mode"];

export const whenOptions = [
  ["unanswered", "Nobody answered"],
  ["unopened", "It was not opened"],
  ["opened", "Opened, but no answer"],
  ["clicked", "Clicked, but no answer"],
] as const;
const whenWords: Record<Step["when"], string> = {
  unanswered: "",
  unopened: " if it was not opened",
  opened: " if it was opened",
  clicked: " if a link was clicked",
};

/** "After 3 days", "7 days later, if it was opened". */
export const stepTime = ({ days, when }: Pick<Step, "days" | "when">, index: number) =>
  `${index ? `${plural(days, "day")} later` : `After ${plural(days, "day")}`}${whenWords[when] && `,${whenWords[when]}`}`;

export const stepText = ({ write, text }: Pick<Step, "write" | "text">) =>
  write === "ai"
    ? "The AI writes a short reminder from the conversation"
    : write === "guided"
      ? `The AI writes: ${text.replace(/\s+/g, " ")}`
      : `Your words: ${text.replace(/\s+/g, " ")}`;

export const modeName: Record<Mode, string> = {
  ask: "You say yes to each one.",
  draft: "Each one goes to Drafts.",
  send: "Each one is sent by itself.",
};

/** What will happen, in one line, for an email that is still being written or that was sent. */
export function planLine(steps: Step[], mode: Mode, firstAt: Date | null) {
  if (!steps.length) return "";
  const more = steps.length - 1;
  const first = firstAt ? coming(firstAt) : stepTime(steps[0] as Step, 0).toLowerCase();
  return `First ${first}${more ? `, then ${more} more` : ""}. ${modeName[mode]} It stops when they answer.`;
}

const counted = (n: number) => (n === 1 ? "the first follow-up" : `follow-up ${n}`);
/** How a plan ended, for the list of finished ones. */
export function resultWords({ result, sent, note }: Pick<FollowUpRow, "result" | "sent" | "note">) {
  switch (result) {
    case "answered":
      return sent ? `Answered after ${counted(sent)}` : "Answered before the first follow-up";
    case "unanswered":
      return `No answer after ${plural(sent, "follow-up")}`;
    case "failed":
      return "Could not be delivered";
    case "clicked":
      return "Stopped, because a link was clicked";
    case "done":
      return "Stopped, because you marked it done";
    case "blocked":
      return note ?? "On your never write to list";
    default:
      return note ?? "You stopped it";
  }
}
export const isGood = (result: FollowUpRow["result"]) =>
  result === "answered" || result === "clicked";
