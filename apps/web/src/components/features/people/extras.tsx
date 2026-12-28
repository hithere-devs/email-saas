import { go } from "@/lib/routes";
import { useIsOn } from "@/lib/use-features";
import { PartTitle } from "./mine";

/*
 * Places for what other features know about a person. Each shows only while its feature is on.
 * They get the main address, and for now lead to the page of that feature.
 */

export function FollowupsPart({ address: _ }: { address: string }) {
  if (!useIsOn("followups")) return null;
  return (
    <section aria-label="Follow-ups">
      <PartTitle>Follow-ups</PartTitle>
      <button type="button" className="link" onClick={() => go("followups")}>
        Open your follow-ups
      </button>
    </section>
  );
}

export function MeetingsPart({ address: _ }: { address: string }) {
  if (!useIsOn("calendar")) return null;
  return (
    <section aria-label="Meetings">
      <PartTitle>Meetings</PartTitle>
      <button type="button" className="link" onClick={() => go("calendar")}>
        Open your calendar
      </button>
    </section>
  );
}
