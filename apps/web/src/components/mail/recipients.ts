import type { Person } from "@/lib/trpc";

type Latest = { from: Person; to: Person[]; cc: Person[]; outgoing: boolean };

/** Everyone in the latest message except the reader. */
export function recipients(latest: Latest | undefined, myAddress: string) {
  if (!latest) return { to: [], cc: [] };
  const seen = new Set([myAddress.toLowerCase()]);
  const others = (people: Person[]) =>
    people.filter(({ address }) => {
      const key = address.toLowerCase();
      return !seen.has(key) && seen.add(key);
    });
  const to = others(latest.outgoing ? latest.to : [latest.from, ...latest.to]);
  return { to, cc: others(latest.cc) };
}
