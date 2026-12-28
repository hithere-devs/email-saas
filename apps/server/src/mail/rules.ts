import type { Lane, Person } from "../db/schema";
import { firstName } from "./html";

type Input = {
  text: string;
  from: Person;
  to: Person[];
  cc?: Person[];
  outgoing: boolean;
  /** Its headers say a program sent it. */
  automated?: boolean;
  unsubscribeUrl?: string | null;
  myAddress: string;
};

/** Addresses that belong to a program or a department, by how they start. */
const department =
  /^(notif(y|ications?)|alerts?|billing|invoices?|payments?|statements?|bookings?|orders?|receipts?|shipping|updates?|support|team|hello|info|accounts?|security|verify|verification|services?|mailer|postmaster|calendar|reminders?|invitations?|news(letter)?)\d*[@+._-]/i;
/** These say so wherever they stand, like "jobs-noreply" or "calendar-notification". */
const unattended = /(^|[+._-])(no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?)\d*[@+._-]/i;
/** The same question for the database, about the part before the @ with the @ behind it. */
export const automatedPattern = `(${department.source})|(${unattended.source})`;
export function isAutomatedAddress(address: string) {
  const name = `${address.split("@")[0]}@`;
  return department.test(name) || unattended.test(name);
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** People other than the owner of the mailbox. Empty for a note someone sent to themselves. */
export const otherPeople = (people: Person[], myAddress: string) =>
  people.filter((p) => !sameAddress(p.address, myAddress));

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
    const [other] = otherPeople([...latest.to, ...(latest.cc ?? [])], latest.myAddress);
    return ask && other
      ? { lane: "waiting", ask: `Waiting on ${firstName(other)}` }
      : { lane: "read", ask: null };
  }
  if (latest.unsubscribeUrl) return { lane: "rest", ask: null };
  if (latest.automated || isAutomatedAddress(latest.from.address))
    return { lane: "read", ask: null };
  const toMe = latest.to.some((p) => sameAddress(p.address, latest.myAddress));
  return ask && toMe ? { lane: "reply", ask } : { lane: "read", ask: null };
}
