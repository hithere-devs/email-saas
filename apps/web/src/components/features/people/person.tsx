import { ArrowLeft } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { fileSize, plural, recently, shortTime, silence } from "@/lib/format";
import { go } from "@/lib/routes";
import { type Features, useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { useKeys } from "@/lib/use-keys";
import { Act, Acts } from "../../mail/answer";
import { Side, useDesk } from "../../mail/desk";
import { MailboxTag } from "../../mail/mailbox";
import { ListSkeleton } from "../../mail/thread-list";
import { LookInside } from "../documents/look-inside";
import { FollowupsPart, MeetingsPart } from "./extras";
import { MinePart, mineParts, PartTitle } from "./mine";
import { SamePerson } from "./same";
import { howLong, type PersonData, useContactThem, usePeopleActions, useWide } from "./shared";

type Part = Features["people"]["settings"]["parts"][number];

/** Everything about one person: their mail on the left, what you wrote down on the right. */
export function PersonView({ address }: { address: string }) {
  const trpc = useTRPC();
  const { view } = useDesk();
  const { feature } = useFeature("people");
  const { data, isPending, error, refetch } = useQuery(trpc.people.get.queryOptions({ address }));
  const { write, task } = useContactThem();
  const isWide = useWide();
  const back = () => go("people");
  useKeys(
    view.kind === "context"
      ? { Escape: back, w: data && (() => write(data)), a: data && task && (() => task(data)) }
      : {},
    1,
  );
  if (isPending || !feature) return <ListSkeleton />;
  if (error)
    return (
      <div className="column grid justify-items-start gap-5 pt-16">
        <h1 className="flare text-3xl">
          {error.data?.code === "NOT_FOUND" ? "No mail with this address" : error.message}
        </h1>
        <span className="flex gap-2">
          <button type="button" className="btn btn-go" onClick={back}>
            Go to People
          </button>
          <button type="button" className="btn btn-text" onClick={() => refetch()}>
            Try again
          </button>
        </span>
      </div>
    );
  const parts = feature.settings.parts;
  const here = isWide ? parts.filter((part) => !mineParts.includes(part)) : parts;
  return (
    <article className="h-full overflow-y-auto">
      <div className="column pt-2">
        <button type="button" className="btn btn-text -ml-2.5 px-2.5" onClick={back}>
          <ArrowLeft size={16} aria-hidden="true" /> People
          <span aria-hidden="true" className="key max-wide:hidden">
            Esc
          </span>
        </button>
      </div>
      <div className="column arrive pt-6 pb-20">
        <Heading person={data} />
        <SamePerson address={data.address} />
        <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-10">
          {here.map((part) =>
            mineParts.includes(part) ? (
              <MinePart key={part} part={part} person={data} />
            ) : (
              <TheirPart key={part} part={part} person={data} />
            ),
          )}
          <FollowupsPart address={data.address} />
          <MeetingsPart address={data.address} />
        </div>
      </div>
      <Side>
        <div className="flex min-h-0 flex-1 flex-col">
          {isWide && (
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-8 overflow-y-auto px-10 pt-6 pb-10">
              {parts
                .filter((part) => mineParts.includes(part))
                .map((part) => (
                  <MinePart key={part} part={part} person={data} />
                ))}
            </div>
          )}
          <Acts>
            <Act name="Write" keys="W" onClick={() => write(data)} />
            {task && <Act name="Task for the agent" keys="A" onClick={() => task(data)} />}
          </Acts>
        </div>
      </Side>
    </article>
  );
}

function Heading({ person }: { person: PersonData }) {
  const { split, join } = usePeopleActions();
  const [adding, setAdding] = useState(false);
  const [other, setOther] = useState("");
  const several = person.addresses.length > 1;
  const add = () =>
    join.mutate(
      { address: person.address, other },
      {
        onSuccess: () => {
          setAdding(false);
          setOther("");
        },
      },
    );
  return (
    <header>
      {person.organisation && <p className="text-lg text-soft">{person.organisation}</p>}
      <h1 className="flare mt-1 text-3xl break-words">{person.name}</h1>
      <ul className="mt-2.5 text-lg">
        {person.addresses.map((address) => (
          <li key={address} className="flex flex-wrap items-center gap-x-3">
            <span className="break-all text-soft">{address}</span>
            {several && (
              <button
                type="button"
                className="btn btn-text h-8! px-2 text-sm! max-wide:h-11!"
                disabled={split.isPending}
                onClick={() =>
                  split.mutate(
                    { address },
                    // The page stays with the others.
                    {
                      onSuccess: () => {
                        const rest = person.addresses.find((a) => a !== address);
                        if (address === person.address && rest)
                          go("people", rest, { replace: true });
                      },
                    },
                  )
                }
              >
                Take out
              </button>
            )}
          </li>
        ))}
      </ul>
      {adding ? (
        <form
          className="mt-2 flex max-w-md flex-wrap items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: it was just opened to be filled in
            autoFocus
            type="email"
            className="input flex-1 basis-52"
            placeholder="Their other address"
            aria-label="Their other address"
            value={other}
            onChange={(event) => setOther(event.target.value)}
          />
          <button type="submit" className="btn btn-go" disabled={!other.trim() || join.isPending}>
            Join
          </button>
          <button type="button" className="btn btn-text" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="btn btn-text -ml-2.5 h-8! px-2.5 text-sm! max-wide:h-11!"
          onClick={() => setAdding(true)}
        >
          Add another address of theirs
        </button>
      )}
    </header>
  );
}

function TheirPart({ part, person }: { part: Part; person: PersonData }) {
  if (part === "about") return <About person={person} />;
  if (part === "numbers") return <Numbers person={person} />;
  if (part === "conversations") return <Conversations person={person} />;
  if (part === "files") return <Files person={person} />;
  return null;
}

function About({ person }: { person: PersonData }) {
  const { feature } = useFeature("people");
  const { ai } = useDesk();
  const { writeAbout, forgetAbout } = usePeopleActions();
  const { about, aboutAt, address } = person;
  const mode = feature?.settings.about;
  if (mode === "never" || (!ai && !about)) return null;
  const write = () => writeAbout.mutate({ address });
  return (
    <section aria-label="In short" aria-busy={writeAbout.isPending}>
      <PartTitle>In short</PartTitle>
      {writeAbout.isPending ? (
        <div role="status" className="grid gap-3 pt-1">
          <span className="text-soft">Reading your mail with {person.name.split(" ")[0]}</span>
          <span className="wait h-4 w-full" />
          <span className="wait h-4 w-3/4" />
        </div>
      ) : about ? (
        <>
          <p className="max-w-[62ch] text-lg leading-normal text-pretty">{about.who}</p>
          {about.open.length > 0 && (
            <ul className="-mx-3 mt-3">
              {about.open.map((point) => (
                <li key={`${point.threadId} ${point.text}`}>
                  <button
                    type="button"
                    className="flex min-h-10 w-full items-baseline gap-3 rounded-md px-3 py-2 text-left hover:bg-hover"
                    title="Open the conversation"
                    onClick={() => go("today", point.threadId)}
                  >
                    <span className="w-14 shrink-0 text-sm font-semibold">
                      {point.by === "you" ? "You" : person.name.split(" ")[0]}
                    </span>
                    <span className="min-w-0 text-pretty">{point.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 flex flex-wrap items-center gap-x-1 text-sm text-soft">
            Written by AI from your mail{aboutAt && `, ${recently(aboutAt)}`}
            {ai && (
              <button
                type="button"
                className="btn btn-text h-8! px-2 text-sm! max-wide:h-11!"
                onClick={write}
              >
                Write it again
              </button>
            )}
            <button
              type="button"
              className="btn btn-text h-8! px-2 text-sm! max-wide:h-11!"
              onClick={() => forgetAbout.mutate({ address })}
            >
              Remove
            </button>
          </p>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-64 text-pretty text-soft">
            {mode === "auto"
              ? "Not written yet. It comes by itself once there is enough mail."
              : "Who they are to you and what is still open, from your mail with them."}
          </p>
          <button type="button" className="btn btn-line" onClick={write}>
            Sum it up
          </button>
        </div>
      )}
      {writeAbout.isError && (
        <p role="alert" className="mt-2 font-medium text-ember">
          {writeAbout.error.message}
        </p>
      )}
    </section>
  );
}

function Numbers({ person }: { person: PersonData }) {
  const n = person.numbers;
  if (!n.lastAt) return <p className="text-soft">There is no mail with them yet.</p>;
  const first = person.name.split(" ")[0];
  const facts: [string, string | null][] = [
    ["Last contact", `${recently(n.lastAt)}, from ${n.lastByYou ? "you" : first}`],
    ["Waiting for you", n.waitingSince && silence(n.waitingSince)],
    ["First contact", n.firstAt && shortTime(n.firstAt)],
    [
      "Emails",
      `${n.received} from ${first}, ${n.sent} from you, in ${plural(n.conversations, "conversation")}`,
    ],
    [`${first} answers in`, n.theyTakeHours === null ? null : howLong(n.theyTakeHours)],
    ["You answer in", n.youTakeHours === null ? null : howLong(n.youTakeHours)],
    [
      "Opened",
      n.opens?.tracked
        ? `${n.opens.opened} of ${plural(n.opens.tracked, "tracked email")}${n.opens.clicked ? `, clicked in ${n.opens.clicked}` : ""}`
        : null,
    ],
  ];
  return (
    <section aria-label="Numbers">
      <dl className="grid gap-x-10 gap-y-1.5 wide:grid-cols-[auto_minmax(0,1fr)]">
        {facts.map(
          ([name, value]) =>
            value && (
              <div key={name} className="contents max-wide:flex max-wide:gap-3">
                <dt className="text-soft max-wide:w-32 max-wide:shrink-0">{name}</dt>
                <dd className="font-medium first-letter:uppercase">{value}</dd>
              </div>
            ),
        )}
      </dl>
    </section>
  );
}

function Conversations({ person }: { person: PersonData }) {
  const trpc = useTRPC();
  const list = useInfiniteQuery(
    trpc.people.threads.infiniteQueryOptions(
      { address: person.address },
      { getNextPageParam: (page) => page.nextCursor },
    ),
  );
  const threads = list.data?.pages.flatMap((page) => page.threads) ?? [];
  if (list.isSuccess && !threads.length) return null;
  return (
    <section aria-label="Conversations">
      <PartTitle>Conversations</PartTitle>
      {list.isPending && <span className="wait block h-4 w-2/3" />}
      {list.isError && (
        <button type="button" className="btn btn-line" onClick={() => list.refetch()}>
          They did not load. Try again
        </button>
      )}
      <ul className="-mx-3">
        {threads.map((thread) => (
          <li key={thread.id}>
            <button
              type="button"
              className="w-full rounded-md px-3 py-2.5 text-left hover:bg-hover"
              onClick={() => go("today", thread.id)}
            >
              <span className="flex items-baseline gap-3">
                <span
                  className={`min-w-0 flex-1 truncate ${thread.unread ? "font-semibold" : "font-medium"}`}
                >
                  {thread.subject}
                </span>
                <span className="shrink-0 text-sm text-soft">
                  {shortTime(thread.lastMessageAt)}
                </span>
              </span>
              <span className="mt-0.5 block truncate text-soft">
                <MailboxTag id={thread.mailboxId} className="mr-1.5" />
                {thread.status === "inbox" && thread.ask
                  ? thread.ask
                  : (thread.summary ?? thread.snippet)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {list.hasNextPage && (
        <button
          type="button"
          className="btn btn-line mt-3"
          disabled={list.isFetchingNextPage}
          onClick={() => list.fetchNextPage()}
        >
          Older conversations
        </button>
      )}
    </section>
  );
}

const SHOWN = 6;
function Files({ person }: { person: PersonData }) {
  const trpc = useTRPC();
  const { data: files } = useQuery(trpc.people.files.queryOptions({ address: person.address }));
  const [all, setAll] = useState(false);
  if (!files?.length) return null;
  return (
    <section aria-label="Files">
      <PartTitle>Files</PartTitle>
      <ul className="grid gap-0.5">
        {(all ? files : files.slice(0, SHOWN)).map((file) => (
          <li key={file.id} className="flex min-h-10 flex-wrap items-center gap-x-3">
            {file.downloadable ? (
              <a
                className="link min-w-0 truncate"
                href={`/api/attachments/${file.id}`}
                download={file.name}
                title={`Download ${file.name}`}
              >
                {file.name}
              </a>
            ) : (
              <span className="min-w-0 truncate font-medium">{file.name}</span>
            )}
            <span className="shrink-0 text-sm text-soft">
              {fileSize(file.size)}, {file.outgoing ? "you sent it" : "from them"}{" "}
              {shortTime(file.sentAt)}
            </span>
            {file.downloadable && <LookInside source={{ attachmentId: file.id }} file={file} />}
            <button
              type="button"
              className="btn btn-text px-2"
              onClick={() => go("today", file.threadId)}
            >
              Open the mail
            </button>
          </li>
        ))}
      </ul>
      {files.length > SHOWN && !all && (
        <button type="button" className="btn btn-line mt-2" onClick={() => setAll(true)}>
          Show all {files.length}
        </button>
      )}
    </section>
  );
}
