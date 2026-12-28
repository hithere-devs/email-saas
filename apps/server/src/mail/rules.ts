import type { Lane, Person } from "../db/schema";
import { firstName } from "./html";

type Input = {
  text: string;
  from: Person;
  to: Person[];
  outgoing: boolean;
  unsubscribeUrl?: string | null;
  myAddress: string;
};

const automated =
  /^(no-?reply|do-?not-?reply|notifications?|alerts?|billing|statements?|bookings?|receipts?|updates?|support|team|hello|news(letter)?)[@+.-]/i;
const request =
  /\b(can|could|would|will) you\b|\bplease (confirm|review|send|reply|sign|check|approve|let me know)\b|\blet me know\b|\bneed (your|a|you)\b/i;

function findAsk(text: string) {
  const sentences = text
    .split(/\n\s*(?:On .+ wrote:|>)/)[0]
    ?.replace(/\s+/g, " ")
    .match(/[^.!?]+[.!?]?/g);
  const hit =
    sentences?.find((s) => request.test(s)) ?? sentences?.find((s) => s.trim().endsWith("?"));
  const clean = hit?.trim();
  if (!clean) return null;
  return clean.length > 90 ? `${clean.slice(0, 87).trimEnd()}...` : clean;
}

/**
 * Sorts a thread by its latest message with plain rules, so lanes work with no AI model.
 * A model can refine the result later.
 */
export function sortByRules(latest: Input): { lane: Lane; ask: string | null } {
  const ask = findAsk(latest.text);
  if (latest.outgoing) {
    return ask
      ? { lane: "waiting", ask: `Waiting on ${firstName(latest.to[0]) || "a reply"}` }
      : { lane: "read", ask: null };
  }
  if (latest.unsubscribeUrl) return { lane: "rest", ask: null };
  if (automated.test(latest.from.address)) return { lane: "read", ask: null };
  const toMe = latest.to.some((p) => p.address.toLowerCase() === latest.myAddress.toLowerCase());
  return ask && toMe ? { lane: "reply", ask } : { lane: "read", ask: null };
}
