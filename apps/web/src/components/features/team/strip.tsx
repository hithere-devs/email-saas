import { Menu } from "@base-ui/react/menu";
import { CaretDown, ChatCircle, Check, DotsThree } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { fullTime, plural, recently } from "@/lib/format";
import { go } from "@/lib/routes";
import { usePresence, useRefreshTeam } from "@/lib/team";
import { type TeamConversation, useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { useDesk } from "../../mail/desk";
import { Initials } from ".";

const states = [
  ["open", "Open", "Needs something from you"],
  ["waiting", "Waiting", "The other side has to answer"],
  ["closed", "Closed", "Finished. The same as Done"],
] as const;

/** One line about working on this together. Notes and what happened open below it. */
export function Strip({ threadId }: { threadId: string }) {
  const trpc = useTRPC();
  const { view } = useDesk();
  const refresh = useRefreshTeam();
  const { data } = useQuery(
    trpc.team.conversation.queryOptions({ threadId }, { refetchInterval: 6000 }),
  );
  usePresence(threadId, "reading", true);
  const names = useQuery(trpc.team.names.queryOptions(undefined, { staleTime: 60_000 })).data;
  const me = names?.find((p) => p.me)?.id;
  const [opened, setOpened] = useState<boolean | null>(null);
  const [giving, setGiving] = useState(false);
  const note = useRef<HTMLTextAreaElement>(null);
  const saving = {
    onSettled: refresh,
    onError: (error: { message: string }) => toast(error.message),
  };
  const assign = useMutation(trpc.team.assign.mutationOptions(saving));
  const setState = useMutation(trpc.team.setState.mutationOptions(saving));
  const mayAnswer = data ? data.right !== "read" : false;
  const mine = Boolean(me) && data?.assignedTo === me;
  const give = (to: string | null) => assign.mutate({ threadIds: [threadId], to });
  const isOpen = opened ?? Boolean(data?.notes.length);
  useKeys(
    view.kind === "context" && data
      ? {
          i: mayAnswer && me !== undefined && (() => give(mine ? null : me)),
          g: mayAnswer && (() => setGiving(true)),
          n:
            data.mayNote &&
            (() => {
              setOpened(true);
              requestAnimationFrame(() => note.current?.focus());
            }),
        }
      : {},
    2,
  );
  if (!data) return <div className="mt-6 h-11" />;
  const holder = data.people.find((p) => p.id === data.assignedTo);
  const state = states.find(([id]) => id === data.state) ?? states[0];
  const label = !holder ? "Nobody has it" : mine ? "You have it" : `${holder.name} has it`;

  return (
    <section aria-label="Working on this together" className="mt-6 rounded-lg border">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 py-1 pr-2 pl-1.5">
        <Menu.Root open={giving} onOpenChange={setGiving}>
          <Menu.Trigger className="btn btn-text px-2 text-ink" disabled={!mayAnswer}>
            {holder && <Initials name={holder.name} me={mine} />}
            <span className="max-w-[12rem] truncate">{label}</span>
            {holder?.away && <span className="font-normal text-soft">(away)</span>}
            {mayAnswer && <CaretDown size={11} weight="bold" className="text-soft" />}
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={4} align="start" collisionPadding={8} className="z-50">
              <Menu.Popup className="popup">
                {data.people
                  .filter((p) => p.role !== "read")
                  .map((p) => (
                    <Menu.Item key={p.id} className="popup-item" onClick={() => give(p.id)}>
                      <Initials name={p.name} me={p.id === me} />
                      <span className="min-w-0 truncate">
                        {p.id === me ? "Me" : p.name}
                        {p.away && <span className="text-soft"> (away)</span>}
                      </span>
                      {p.id === data.assignedTo && (
                        <Check size={14} weight="bold" className="ml-auto" aria-label="Has it" />
                      )}
                    </Menu.Item>
                  ))}
                {holder && (
                  <>
                    <Menu.Separator className="my-1 border-t" />
                    <Menu.Item className="popup-item" onClick={() => give(null)}>
                      Nobody
                    </Menu.Item>
                  </>
                )}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        {mayAnswer && !holder && me && (
          <button
            type="button"
            className="btn btn-line"
            disabled={assign.isPending}
            onClick={() => give(me)}
          >
            Take it{" "}
            <span aria-hidden="true" className="key max-wide:hidden">
              I
            </span>
          </button>
        )}
        <Menu.Root>
          <Menu.Trigger className="btn btn-text px-2" disabled={!mayAnswer}>
            {state[1]}
            {mayAnswer && <CaretDown size={11} weight="bold" />}
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={4} align="start" collisionPadding={8} className="z-50">
              <Menu.Popup className="popup">
                {states.map(([id, name, text]) => (
                  <Menu.Item
                    key={id}
                    className="popup-item"
                    onClick={() => setState.mutate({ threadId, state: id })}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{name}</span>
                      <span className="block text-sm text-soft">{text}</span>
                    </span>
                    {id === data.state && <Check size={14} weight="bold" aria-label="Now" />}
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <button
          type="button"
          className="btn btn-text ml-auto px-2"
          aria-expanded={isOpen}
          onClick={() => setOpened(!isOpen)}
        >
          <ChatCircle size={16} aria-hidden="true" />
          {data.notes.length ? plural(data.notes.length, "note") : "Notes"}
        </button>
      </div>
      <Present people={data.present} />
      {data.held.map((mail) => (
        <p key={mail.id} className="border-t px-3.5 py-2.5">
          {mail.mine ? "Your answer waits" : `An answer by ${mail.by} waits`} for a yes.{" "}
          {!mail.mine && (
            <button type="button" className="link" onClick={() => go("team", "approvals")}>
              Look at it
            </button>
          )}
        </p>
      ))}
      {isOpen && <Together data={data} threadId={threadId} field={note} onSaved={refresh} />}
    </section>
  );
}

function Present({ people }: { people: TeamConversation["present"] }) {
  const names = (doing: string) => people.filter((p) => p.doing === doing).map((p) => p.name);
  const say = (list: string[], what: string) =>
    list.length > 0 &&
    `${new Intl.ListFormat("en-GB").format(list)} ${list.length > 1 ? "are" : "is"} ${what}`;
  const answering = say(names("answering"), "writing an answer");
  const reading = say(names("reading"), "reading this");
  return (
    <p role="status" className="px-3.5 pb-2 empty:hidden">
      {answering && <span className="font-semibold text-ember">{answering}. </span>}
      {reading && <span className="text-soft">{reading} now.</span>}
    </p>
  );
}

const deeds = (e: TeamConversation["events"][number]) => {
  const who = e.name || "The app";
  if (e.deed === "given") return `${who} gave it to ${e.detail}`;
  if (e.deed === "taken") return `${who} took it`;
  if (e.deed === "released") return `${who} gave it back`;
  if (e.deed === "answered") return `${who} answered`;
  if (e.deed === "asked") return `${who} wrote an answer and asked for a yes`;
  if (e.deed === "approved") return `${who} said yes to the answer`;
  if (e.deed === "refused") return `${who} sent the answer back${e.detail ? `: ${e.detail}` : ""}`;
  return `${who} ${e.detail === "closed" ? "closed it" : e.detail === "waiting" ? "set it to waiting" : "opened it again"}`;
};

function Together({
  data,
  threadId,
  field,
  onSaved,
}: {
  data: TeamConversation;
  threadId: string;
  field: React.RefObject<HTMLTextAreaElement | null>;
  onSaved: () => void;
}) {
  const [history, setHistory] = useState(false);
  return (
    <div className="border-t px-3.5 pt-3 pb-3.5">
      {data.notes.length > 0 && (
        <ul className="mb-3 grid gap-3">
          {data.notes.map((note) => (
            <Note
              key={note.id}
              note={note}
              people={data.people}
              mayRemove={note.mine || data.right === "own" || data.right === "manage"}
              onSaved={onSaved}
            />
          ))}
        </ul>
      )}
      {data.mayNote && (
        <NoteField threadId={threadId} people={data.people} field={field} onSaved={onSaved} />
      )}
      {data.events.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            className="btn btn-text -ml-3"
            aria-expanded={history}
            onClick={() => setHistory(!history)}
          >
            {history ? "Hide what happened" : "What happened"}
          </button>
          {history && (
            <ol className="mt-2 grid gap-1">
              {data.events.map((event) => (
                <li key={event.id} className="text-pretty">
                  {deeds(event)}{" "}
                  <time
                    className="text-soft"
                    dateTime={event.createdAt.toISOString()}
                    title={fullTime(event.createdAt)}
                  >
                    {recently(event.createdAt)}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

type People = TeamConversation["people"];

/** Shows the names in a note, so it is clear who was told. */
function withNames(text: string, people: People, mentions: string[]) {
  const named = people.filter((p) => mentions.includes(p.id));
  const words = named.flatMap((p) => [p.name, p.name.split(" ")[0] ?? p.name]);
  if (!words.length) return text;
  const pattern = new RegExp(
    `(@(?:${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`,
    "gi",
  );
  return text.split(pattern).map((part, i) =>
    i % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts of one text never change order
      <span key={i} className="font-semibold">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function Note({
  note,
  people,
  mayRemove,
  onSaved,
}: {
  note: TeamConversation["notes"][number];
  people: People;
  mayRemove: boolean;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  const change = useMutation(
    trpc.team.changeNote.mutationOptions({
      onSuccess: () => setEditing(false),
      onError: (error) => toast(error.message),
      onSettled: onSaved,
    }),
  );
  return (
    <li className="flex gap-2.5">
      <Initials name={note.name} me={note.mine} className="mt-px" />
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <span className="font-semibold">{note.mine ? "You" : note.name}</span>
          <time
            className="text-sm text-soft"
            dateTime={note.createdAt.toISOString()}
            title={fullTime(note.createdAt)}
          >
            {recently(note.createdAt)}
            {note.editedAt && ", changed"}
          </time>
        </p>
        {editing ? (
          <form
            className="mt-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (text.trim()) change.mutate({ id: note.id, text: text.trim() });
            }}
          >
            <textarea
              aria-label="Change your note"
              className="input field-sizing-content min-h-16 resize-none"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <span className="mt-1.5 flex gap-1">
              <button type="submit" className="btn btn-go" disabled={change.isPending}>
                Save
              </button>
              <button type="button" className="btn btn-text" onClick={() => setEditing(false)}>
                Leave it
              </button>
            </span>
          </form>
        ) : (
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {withNames(note.text, people, note.mentions)}
          </p>
        )}
      </div>
      {(note.mine || mayRemove) && !editing && (
        <Menu.Root>
          <Menu.Trigger className="btn-icon -my-1.5" aria-label="Change this note">
            <DotsThree size={18} weight="bold" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={4} align="end" className="z-50">
              <Menu.Popup className="popup min-w-36!">
                {note.mine && (
                  <Menu.Item
                    className="popup-item"
                    onClick={() => {
                      setText(note.text);
                      setEditing(true);
                    }}
                  >
                    Change
                  </Menu.Item>
                )}
                <Menu.Item
                  className="popup-item"
                  onClick={() => change.mutate({ id: note.id, text: null })}
                >
                  Remove
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
    </li>
  );
}

/** Notes stay in the app. An @ offers the names of the people who would be told. */
function NoteField({
  threadId,
  people,
  field,
  onSaved,
}: {
  threadId: string;
  people: People;
  field: React.RefObject<HTMLTextAreaElement | null>;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const hint = useId();
  const [text, setText] = useState("");
  const save = useMutation(
    trpc.team.note.mutationOptions({
      onSuccess: () => setText(""),
      onError: (error) => toast(error.message),
      onSettled: onSaved,
    }),
  );
  const typed = text.match(/@([\p{L}\p{N} ]{0,30})$/u)?.[1]?.toLowerCase();
  const offers =
    typed === undefined
      ? []
      : people.filter(
          (p) => p.name.toLowerCase().startsWith(typed) && p.name.toLowerCase() !== typed,
        );
  const send = () => text.trim() && !save.isPending && save.mutate({ threadId, text: text.trim() });
  const pick = (name: string) => {
    setText(text.replace(/@[\p{L}\p{N} ]{0,30}$/u, `@${name} `));
    field.current?.focus();
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <textarea
        ref={field}
        aria-label="Write a note"
        aria-describedby={hint}
        placeholder="Write a note"
        className="input field-sizing-content block min-h-11 resize-none"
        maxLength={5000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.stopPropagation();
            send();
          } else if (event.key === "Tab" && offers[0]) {
            event.preventDefault();
            pick(offers[0].name);
          } else if (event.key === "Escape") {
            event.stopPropagation();
            event.currentTarget.blur();
          }
        }}
      />
      {offers.length > 0 && (
        <span className="mt-1.5 flex flex-wrap gap-1">
          {offers.slice(0, 6).map((p, i) => (
            <button key={p.id} type="button" className="btn btn-line" onClick={() => pick(p.name)}>
              @{p.name}
              {i === 0 && (
                <span aria-hidden="true" className="key max-wide:hidden">
                  Tab
                </span>
              )}
            </button>
          ))}
        </span>
      )}
      <span className="mt-1.5 flex items-center gap-3">
        <button
          type="submit"
          className={clsx("btn btn-line", !text.trim() && "hidden")}
          disabled={save.isPending}
        >
          Save the note
        </button>
        <span id={hint} className="text-sm text-soft">
          Only people in this mailbox see notes. Name someone with @ to tell them.
        </span>
      </span>
    </form>
  );
}
