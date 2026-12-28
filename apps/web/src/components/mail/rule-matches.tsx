import { personName, plural, shortTime } from "@/lib/format";
import type { Person } from "@/lib/trpc";

type Shown = {
  rule: { fromAddress: string | null; actionLabel: string };
  matches: { id: string; subject: string; people: Person[]; lastMessageAt: Date }[];
};

/** What a rule does, and the mail it fits, so nobody turns on a rule without seeing its effect. */
export function RuleMatches({ rule, matches, ahead }: Shown & { ahead?: boolean }) {
  const found = plural(matches.length, "conversation");
  return (
    <div>
      <p className="text-pretty">
        <span className="font-semibold">{rule.actionLabel}</span>
        <span className="text-soft">
          {rule.fromAddress ? ` for mail from ${rule.fromAddress}. ` : " for mail that fits. "}
          {!matches.length
            ? ahead
              ? "Nothing in your inbox now would have fitted."
              : "It matches nothing in your inbox now."
            : ahead
              ? `It would have caught ${found} you have now. Those stay where they are:`
              : `It matches ${found} you have now:`}
        </span>
      </p>
      {matches.length > 0 && (
        <ul className="mt-1.5 max-h-52 overflow-y-auto">
          {matches.map((match) => (
            <li key={match.id} className="flex items-baseline gap-2 py-1">
              <span className="truncate font-medium">{match.subject}</span>
              <span className="shrink-0 text-sm text-soft">
                {match.people[0] ? personName(match.people[0]) : ""}
              </span>
              <span className="ml-auto shrink-0 text-sm text-soft">
                {shortTime(match.lastMessageAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
