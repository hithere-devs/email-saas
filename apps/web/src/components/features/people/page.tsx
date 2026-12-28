import { PeopleList } from "./list";
import { PersonView } from "./person";

/** Everyone, or one person when an address follows. "due" is the list of those to write to. */
export function PeoplePage({ part }: { part: string | null }) {
  return part?.includes("@") ? (
    <PersonView key={part} address={part} />
  ) : (
    <PeopleList key={part} due={part === "due"} />
  );
}
