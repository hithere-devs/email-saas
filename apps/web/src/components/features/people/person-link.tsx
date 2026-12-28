import { peopleNames, personName } from "@/lib/format";
import { go } from "@/lib/routes";
import type { Person } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { useDesk } from "../../mail/desk";

/** Whether the name of someone leads to their page: not while it is off, and not your own. */
export const usePeopleLinks = () => {
  const people = useFeatures()?.people;
  const { boxes } = useDesk();
  const own = new Set(boxes.map((box) => box.address.toLowerCase()));
  return (person: Person) =>
    Boolean(people?.on && people.settings.links) && !own.has(person.address.toLowerCase());
};

/** A name that opens the page of that person. Plain words while that is turned off. */
export function PersonLink({ person, className }: { person: Person; className?: string }) {
  const leads = usePeopleLinks()(person);
  if (!leads) return <span className={className}>{personName(person)}</span>;
  return (
    <button
      type="button"
      title={`${person.address}. Open their page`}
      className={`rounded-sm decoration-1 underline-offset-[0.2em] hover:underline ${className ?? ""}`}
      onClick={() => go("people", person.address.toLowerCase())}
    >
      {personName(person)}
    </button>
  );
}

/** Who a conversation is with, as names that can be opened. */
export function PeopleLinks({ people }: { people: Person[] }) {
  const leads = usePeopleLinks();
  const [first, second, ...more] = people;
  if (!first || !leads(first)) return peopleNames(people);
  return (
    <>
      <PersonLink person={first} />
      {second && (
        <>
          , <PersonLink person={second} />
        </>
      )}
      {more.length > 0 && ` +${more.length}`}
    </>
  );
}
