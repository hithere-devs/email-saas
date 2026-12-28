import { X } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { personName } from "@/lib/format";
import { type Person, useTRPC } from "@/lib/trpc";

const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function PeopleField({
  label,
  people,
  onChange,
  autoFocus,
}: {
  label: string;
  people: Person[];
  onChange: (people: Person[]) => void;
  autoFocus?: boolean;
}) {
  const trpc = useTRPC();
  const { data: contacts = [] } = useQuery(
    trpc.contacts.queryOptions(undefined, { staleTime: 300_000 }),
  );
  const [text, setText] = useState("");
  const [problem, setProblem] = useState(false);
  const id = useId();

  const add = (raw: string) => {
    const address = raw.trim().replace(/[,;]$/, "").toLowerCase();
    if (!address) return setProblem(false);
    if (!looksLikeEmail.test(address)) return setProblem(true);
    const known = contacts.find((c) => c.address.toLowerCase() === address);
    if (!people.some((p) => p.address.toLowerCase() === address))
      onChange([...people, known ?? { name: "", address }]);
    setText("");
    setProblem(false);
  };

  return (
    <div className="shrink-0 border-b px-4 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor={id} className="w-10 text-soft">
          {label}
        </label>
        {people.map((person) => (
          <span
            key={person.address}
            title={person.address}
            className="flex h-7 items-center gap-0.5 rounded-sm bg-hover pr-0.5 pl-2"
          >
            {personName(person)}
            <button
              type="button"
              aria-label={`Remove ${personName(person)}`}
              className="grid size-6 place-items-center rounded-sm hover:bg-line"
              onClick={() => onChange(people.filter((p) => p !== person))}
            >
              <X size={11} weight="bold" />
            </button>
          </span>
        ))}
        <input
          id={id}
          type="email"
          list={`${id}-contacts`}
          // biome-ignore lint/a11y/noAutofocus: a new message starts with who it is for
          autoFocus={autoFocus}
          autoComplete="off"
          className="h-7 min-w-32 flex-1 bg-transparent outline-none"
          value={text}
          aria-invalid={problem}
          aria-describedby={problem ? `${id}-problem` : undefined}
          onChange={(event) => {
            const { value } = event.target;
            // Picking a suggestion fills in a full known address at once.
            if (value.length - text.length > 1 && contacts.some((c) => c.address === value))
              add(value);
            else setText(value);
          }}
          onKeyDown={(event) => {
            if (["Enter", ",", ";"].includes(event.key) && text && !event.metaKey) {
              event.preventDefault();
              add(text);
            } else if (event.key === "Backspace" && !text) onChange(people.slice(0, -1));
          }}
          onBlur={() => add(text)}
        />
        <datalist id={`${id}-contacts`}>
          {contacts.map((c) => (
            <option key={c.address} value={c.address}>
              {c.name}
            </option>
          ))}
        </datalist>
      </div>
      {problem && (
        <p
          id={`${id}-problem`}
          role="alert"
          className="pt-1 pb-1 pl-8 text-sm font-medium text-ember"
        >
          "{text}" is not a full email address.
        </p>
      )}
    </div>
  );
}
