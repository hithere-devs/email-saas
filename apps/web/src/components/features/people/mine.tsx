import { Plus, Trash, X } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { dayName, plural, recently } from "@/lib/format";
import { type Features, useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { Stepper, Switch } from "../../mail/controls";
import { type PersonData, useContactThem, usePeopleActions } from "./shared";

type Part = Features["people"]["settings"]["parts"][number];
export const mineParts: Part[] = ["keep", "notes", "tags", "fields"];

/** What you wrote down about someone. It is yours, so it stands on your side. */
export function Mine({ address, short }: { address: string; short?: boolean }) {
  const trpc = useTRPC();
  const { feature } = useFeature("people");
  const { data } = useQuery(trpc.people.get.queryOptions({ address }, { staleTime: 30_000 }));
  if (!data || !feature) return <span className="wait block h-4 w-2/3" />;
  const parts = feature.settings.parts.filter((part) => mineParts.includes(part));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      {parts.map((part) => (
        <MinePart key={part} part={part} person={data} short={short} />
      ))}
      {!parts.length && (
        <p className="text-soft">
          Last contact {data.numbers.lastAt ? recently(data.numbers.lastAt) : "unknown"}
        </p>
      )}
    </div>
  );
}

export function MinePart({
  part,
  person,
  short,
}: {
  part: Part;
  person: PersonData;
  short?: boolean;
}) {
  const { feature } = useFeature("people");
  if (part === "keep") return feature?.settings.keep ? <Keep person={person} /> : null;
  if (part === "notes") return <Notes person={person} short={short} />;
  if (part === "tags") return <Tags person={person} />;
  if (part === "fields") return <Fields person={person} />;
  return null;
}

export const PartTitle = ({ children }: { children: React.ReactNode }) => (
  <h2 className="mb-2 text-lg font-semibold">{children}</h2>
);

function Keep({ person }: { person: PersonData }) {
  const { feature } = useFeature("people");
  const { update, later } = usePeopleActions();
  const { write } = useContactThem();
  const text = useId();
  const { weeks, dueAt } = person.keep;
  const { address } = person;
  const first = person.name.split(" ")[0];
  const isDue = dueAt && dueAt <= new Date();
  return (
    <section aria-label="Keep in touch">
      <div className="flex items-start justify-between gap-6">
        <div>
          <PartTitle>Keep in touch</PartTitle>
          <p id={text} className="-mt-1.5 text-pretty text-soft">
            {!weeks
              ? "Get a reminder when it has been quiet for a while."
              : isDue
                ? `It is time to write to ${first}.`
                : `Next reminder: ${dueAt ? dayName(dueAt) : "soon"}, unless you are in contact before.`}
          </p>
        </div>
        <Switch
          label="Keep in touch"
          describedBy={text}
          on={Boolean(weeks)}
          onChange={(on) =>
            update.mutate({ address, keepWeeks: on ? (feature?.settings.keepWeeks ?? 6) : null })
          }
        />
      </div>
      {weeks && (
        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          <span className="text-lg">Every</span>
          <Stepper
            label="Weeks between"
            value={weeks}
            min={1}
            max={52}
            unit={["week", "weeks"]}
            onChange={(keepWeeks) => update.mutate({ address, keepWeeks })}
          />
        </div>
      )}
      {isDue && (
        <div className="mt-3 flex flex-wrap gap-1">
          <button type="button" className="btn btn-go" onClick={() => write(person)}>
            Write now
          </button>
          <button
            type="button"
            className="btn btn-text"
            onClick={() => later.mutate({ address, days: 7 })}
          >
            Remind me in a week
          </button>
        </div>
      )}
    </section>
  );
}

function Notes({ person, short }: { person: PersonData; short?: boolean }) {
  const { addNote, changeNote } = usePeopleActions();
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const notes = short ? person.notes.slice(0, 3) : person.notes;
  const add = () => {
    if (!text.trim()) return;
    addNote.mutate({ address: person.address, text }, { onSuccess: () => setText("") });
  };
  const saves = (event: React.KeyboardEvent) =>
    event.key === "Enter" && (event.metaKey || event.ctrlKey);
  return (
    <section aria-label="Notes">
      <PartTitle>Notes</PartTitle>
      <textarea
        className="input field-sizing-content min-h-11 resize-none leading-normal"
        placeholder={`Something to remember about ${person.name.split(" ")[0]}`}
        aria-label="New note"
        maxLength={5000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => saves(event) && add()}
      />
      {text.trim() && (
        <button
          type="button"
          className="btn btn-go mt-2"
          disabled={addNote.isPending}
          onClick={add}
        >
          Save note
        </button>
      )}
      <ul className="mt-3 grid gap-3 empty:hidden">
        {notes.map((note) => (
          <li key={note.id}>
            {editing?.id === note.id ? (
              <>
                <textarea
                  // biome-ignore lint/a11y/noAutofocus: it was just opened to be changed
                  autoFocus
                  className="input field-sizing-content resize-none leading-normal"
                  aria-label="Change the note"
                  maxLength={5000}
                  value={editing.text}
                  onChange={(event) => setEditing({ id: note.id, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.stopPropagation();
                    setEditing(null);
                  }}
                />
                <span className="mt-2 flex gap-1">
                  <button
                    type="button"
                    className="btn btn-go"
                    disabled={!editing.text.trim()}
                    onClick={() =>
                      changeNote.mutate(editing, { onSuccess: () => setEditing(null) })
                    }
                  >
                    Save
                  </button>
                  <button type="button" className="btn btn-text" onClick={() => setEditing(null)}>
                    Put it back
                  </button>
                </span>
              </>
            ) : (
              <>
                <p className="break-words whitespace-pre-wrap">{note.text}</p>
                <p className="flex items-center gap-1 text-sm text-soft">
                  {dayName(note.createdAt)}
                  {!short && (
                    <>
                      <button
                        type="button"
                        className="btn btn-text ml-1 h-8! px-2 text-sm! max-wide:h-11!"
                        onClick={() => setEditing({ id: note.id, text: note.text })}
                      >
                        Change
                      </button>
                      <button
                        type="button"
                        className="btn-icon"
                        aria-label="Delete this note"
                        title="Delete this note"
                        onClick={() => changeNote.mutate({ id: note.id, text: null })}
                      >
                        <Trash size={15} />
                      </button>
                    </>
                  )}
                </p>
              </>
            )}
          </li>
        ))}
      </ul>
      {short && person.notes.length > 3 && (
        <p className="mt-2 text-sm text-soft">{plural(person.notes.length - 3, "older note")}</p>
      )}
    </section>
  );
}

function Tags({ person }: { person: PersonData }) {
  const trpc = useTRPC();
  const { update } = usePeopleActions();
  const { data: facets } = useQuery(trpc.people.facets.queryOptions({}, { staleTime: 60_000 }));
  const [text, setText] = useState("");
  const known = useId();
  const { address, tags } = person;
  const add = () => {
    const tag = text.trim();
    if (tag) update.mutate({ address, tags: [...tags, tag] }, { onSuccess: () => setText("") });
  };
  return (
    <section aria-label="Tags">
      <PartTitle>Tags</PartTitle>
      <div className="flex flex-wrap items-center gap-1.5">
        {tags.map((tag) => (
          <span
            key={tag}
            className="flex h-9 items-center rounded-md bg-hover pl-3 font-medium max-wide:h-11"
          >
            {tag}
            <button
              type="button"
              className="btn-icon"
              aria-label={`Remove ${tag}`}
              onClick={() => update.mutate({ address, tags: tags.filter((t) => t !== tag) })}
            >
              <X size={12} weight="bold" />
            </button>
          </span>
        ))}
        <input
          className="input w-40!"
          placeholder="Add a tag"
          aria-label="Add a tag"
          list={known}
          maxLength={30}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add();
          }}
          onBlur={add}
        />
        <datalist id={known}>
          {facets?.tags
            .filter((t) => !tags.includes(t.name))
            .map((t) => (
              <option key={t.name} value={t.name} />
            ))}
        </datalist>
      </div>
    </section>
  );
}

const usual = ["Phone", "Role", "Birthday", "Address"];
/** Name, organisation and what else you want to know. Each line saves when you leave it. */
function Fields({ person }: { person: PersonData }) {
  const { update } = usePeopleActions();
  const { address, fields } = person;
  const [name, setName] = useState("");
  const save = (next: PersonData["fields"]) => update.mutate({ address, fields: next });
  const missing = usual.filter(
    (u) => !fields.some((f) => f.name.toLowerCase() === u.toLowerCase()),
  );
  const add = (field: string) => {
    if (!field.trim()) return;
    save([...fields, { name: field.trim(), value: "" }]);
    setName("");
  };
  return (
    <section aria-label="Details">
      <PartTitle>Details</PartTitle>
      <div className="grid gap-1">
        <Line
          name="Name"
          value={person.ownName ?? person.name}
          onSave={(value) => update.mutate({ address, name: value || null })}
        />
        <Line
          name="Organisation"
          value={person.organisation ?? ""}
          onSave={(value) => update.mutate({ address, organisation: value || null })}
        />
        {fields.map((field, i) => (
          <Line
            // biome-ignore lint/suspicious/noArrayIndexKey: two lines may have the same name
            key={`${i} ${field.name}`}
            name={field.name}
            value={field.value}
            focus={!field.value && i === fields.length - 1}
            onSave={(value) => save(fields.map((f, n) => (n === i ? { ...f, value } : f)))}
            onRemove={() => save(fields.filter((_, n) => n !== i))}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {missing.map((field) => (
          <button
            key={field}
            type="button"
            className="btn btn-text gap-1.5! px-2.5 first:-ml-2.5"
            onClick={() => add(field)}
          >
            <Plus size={12} weight="bold" aria-hidden="true" /> {field}
          </button>
        ))}
        <input
          className="input w-40!"
          placeholder="Something else"
          aria-label="Name of a new line"
          maxLength={40}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add(name);
          }}
        />
      </div>
    </section>
  );
}

function Line({
  name,
  value,
  focus,
  onSave,
  onRemove,
}: {
  name: string;
  value: string;
  focus?: boolean;
  onSave: (value: string) => void;
  onRemove?: () => void;
}) {
  const [text, setText] = useState(value);
  const [before, setBefore] = useState(value);
  // Saved words, or a change from elsewhere, take the place of what was here.
  if (before !== value) {
    setBefore(value);
    setText(value);
  }
  const keep = () => text.trim() !== value && onSave(text.trim());
  return (
    <label className="flex items-center gap-2">
      <span className="w-28 shrink-0 truncate text-soft" title={name}>
        {name}
      </span>
      <input
        // biome-ignore lint/a11y/noAutofocus: the line was just added to be filled in
        autoFocus={focus}
        className="h-10 min-w-0 flex-1 rounded-md bg-transparent px-2 text-lg hover:bg-hover focus:bg-hover max-wide:h-11"
        value={text}
        placeholder="Not filled in"
        maxLength={500}
        onChange={(event) => setText(event.target.value)}
        onBlur={keep}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      {onRemove && (
        <button type="button" className="btn-icon" aria-label={`Remove ${name}`} onClick={onRemove}>
          <X size={12} weight="bold" />
        </button>
      )}
    </label>
  );
}
