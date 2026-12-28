import { useQuery } from "@tanstack/react-query";
import { plural, recently, shortTime } from "@/lib/format";
import { go } from "@/lib/routes";
import { type Person, useTRPC } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { useDesk } from "../../mail/desk";

/** Who you are talking to, above your answer: when you last had contact, and your latest note. */
export function PersonCard({ people }: { people: Person[] }) {
  const trpc = useTRPC();
  const feature = useFeatures()?.people;
  const { boxes } = useDesk();
  const own = new Set(boxes.map((box) => box.address.toLowerCase()));
  const person = people.find((p) => !own.has(p.address.toLowerCase()));
  const shown = Boolean(feature?.on && feature.settings.card && person);
  const address = person?.address.toLowerCase() ?? "";
  const { data } = useQuery(
    trpc.people.get.queryOptions({ address }, { enabled: shown, staleTime: 60_000, retry: false }),
  );
  if (!shown || !data) return null;
  const { numbers, notes, tags, keep } = data;
  const [note] = feature?.settings.cardNotes ? notes : [];
  const facts = [
    numbers.received + numbers.sent === 1
      ? "First email"
      : `${plural(numbers.received + numbers.sent, "email")}${numbers.firstAt ? ` since ${shortTime(numbers.firstAt).replace("Yesterday", "yesterday")}` : ""}`,
    numbers.lastAt && `last ${recently(numbers.lastAt)}`,
    keep.dueAt && keep.dueAt <= new Date() && "time to write",
    ...tags,
  ].filter(Boolean);
  return (
    <button
      type="button"
      className="mx-4 mt-1 block rounded-lg px-3 py-2 text-left hover:bg-hover max-wide:hidden wide:mx-7"
      title={`Open the page of ${data.name}`}
      onClick={() => go("people", address)}
    >
      <span className="block truncate">
        <span className="font-semibold">{data.name}</span>
        {data.organisation && <span className="ml-2 text-soft">{data.organisation}</span>}
      </span>
      <span className="block truncate text-sm text-soft">{facts.join(", ")}</span>
      {note && <span className="mt-1 line-clamp-2 text-pretty">{note.text}</span>}
    </button>
  );
}
