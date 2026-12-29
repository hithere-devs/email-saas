import { MagnifyingGlass } from "@phosphor-icons/react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { personName, shortTime } from "@/lib/format";
import { isReal, serviceName } from "@/lib/mail-service";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import type { useTasksForYou } from "@/lib/use-tasks";
import { FileHits } from "../features/documents/file-hits";
import { AttachButton, FileDrop } from "./attachments";
import { useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { Mic } from "./mic";
import { Pulse } from "./task";

export type Action = { name: string; keys?: string; run: () => void };

function useSettled(value: string, wait: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

/** A sentence is for the agent. A word or two is a search. */
const soundsLikeTalk = (term: string) => /\?$/.test(term) || term.split(/\s+/).length > 3;

type ForYou = ReturnType<typeof useTasksForYou>;

/** One box for finding mail, running a command, and telling the agent what to do. */
export function Search({
  actions,
  forYou,
  onOpenThread,
  onTell,
  children,
}: {
  actions: Action[];
  forYou: ForYou;
  onOpenThread: (id: string) => void;
  onTell: (text: string, spoken?: boolean) => void;
  children: React.ReactNode;
}) {
  const trpc = useTRPC();
  const { agent, view, open, close, scope } = useDesk();
  const active = view.kind === "search";
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const voice = useFeature("voice").feature?.settings;
  const term = text.trim();
  const settled = useSettled(term, 140);
  const search = useQuery(
    trpc.search.queryOptions(
      { query: settled, ...scope },
      { enabled: active && settled.length > 1, placeholderData: keepPreviousData },
    ),
  );
  useEffect(() => {
    if (active) input.current?.focus();
    else {
      input.current?.blur();
      setText("");
    }
  }, [active]);

  const hits = term.length > 1 ? (search.data ?? []) : [];
  const words = term.toLowerCase().split(/\s+/);
  const matching = actions.filter((a) =>
    words.every((word) => a.name.toLowerCase().includes(word)),
  );
  const ask = agent && term.length > 2 && (
    <Command.Item
      key="ask"
      value="ask"
      className="flex items-baseline gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-hover"
      onSelect={() => onTell(term)}
    >
      <span className="shrink-0 font-semibold">Ask or tell</span>
      <span className="min-w-0 truncate text-soft">{term}</span>
    </Command.Item>
  );
  const talkFirst = soundsLikeTalk(term);
  // Results arrive a moment after the words, so the best one is chosen again when they do.
  const best =
    (talkFirst && agent ? "ask" : null) ?? hits[0]?.messageId ?? (ask ? "ask" : matching[0]?.name);
  const [chosen, setChosen] = useState("");
  useEffect(() => setChosen(best ?? ""), [best]);
  return (
    <Command
      shouldFilter={false}
      value={chosen}
      onValueChange={setChosen}
      loop
      label="Search, ask or run a command"
      className="contents"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
    >
      <FileDrop
        add={(drop) => agent && open({ kind: "tell", text: term, drop })}
        className={`flex h-14 shrink-0 items-center gap-1 pr-3 pl-4 wide:pr-5 wide:pl-6 ${
          // On a phone it opens from the top of the screen, and then has all of it.
          active ? "" : "max-wide:hidden"
        }`}
      >
        <MagnifyingGlass size={16} className="shrink-0 text-soft" aria-hidden="true" />
        <Command.Input
          ref={input}
          value={text}
          onValueChange={setText}
          onFocus={() => !active && open({ kind: "search" })}
          onPaste={(event) => {
            // Several lines are a request, and this field has room for one.
            const pasted = event.clipboardData.getData("text/plain").trim();
            if (!agent || !pasted.includes("\n")) return;
            event.preventDefault();
            open({ kind: "tell", text: [term, pasted].filter(Boolean).join("\n") });
          }}
          placeholder={agent ? "Search, ask or tell" : "Search or run a command"}
          className="h-10 min-w-0 flex-1 bg-transparent pl-1.5 text-lg outline-none"
        />
        {active ? (
          <>
            <Mic
              value={text}
              onChange={setText}
              onDone={(said) => {
                if (agent && voice?.startAtOnce && soundsLikeTalk(said.trim())) onTell(said, true);
              }}
            />
            {agent && <AttachButton add={(drop) => open({ kind: "tell", text: term, drop })} />}
            <button type="button" className="btn btn-text" onClick={close}>
              Close{" "}
              <span aria-hidden="true" className="key max-wide:hidden">
                Esc
              </span>
            </button>
          </>
        ) : (
          <>
            <ForYouButton forYou={forYou} />
            {children}
          </>
        )}
      </FileDrop>
      {active && (
        <Command.List className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-4 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-4 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:text-soft">
          {talkFirst && ask}
          {hits.length > 0 && (
            <Command.Group heading="Mail">
              {hits.map((hit) => (
                <Command.Item
                  key={hit.messageId}
                  value={hit.messageId}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 rounded-md px-3 py-2 data-[selected=true]:bg-hover"
                  onSelect={() => {
                    close();
                    onOpenThread(hit.threadId);
                  }}
                >
                  <span className="truncate font-semibold">{hit.subject}</span>
                  <span className="text-sm text-soft">{shortTime(new Date(hit.sentAt))}</span>
                  <span className="col-span-2 truncate text-sm text-soft">
                    <MailboxTag id={hit.mailboxId} className="mr-1.5" />
                    {personName(hit.from)}: {hit.excerpt}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {term.length > 1 && settled === term && !search.isFetching && (
            <OlderMail term={term} found={hits.length} onFound={() => search.refetch()} />
          )}
          <FileHits
            term={settled}
            onOpen={(id) => {
              close();
              onOpenThread(id);
            }}
          />
          {!talkFirst && ask}
          {matching.length > 0 && (
            <Command.Group heading="Commands">
              {matching.map((action) => (
                <Command.Item
                  key={action.name}
                  value={action.name}
                  className="flex items-center rounded-md px-3 py-1.5 max-wide:min-h-11 data-[selected=true]:bg-hover"
                  onSelect={() => {
                    close();
                    action.run();
                  }}
                >
                  {action.name}
                  {action.keys && (
                    <span aria-hidden="true" className="key ml-auto text-soft max-wide:hidden">
                      {action.keys}
                    </span>
                  )}
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {settled === term && !search.isFetching && (
            <Command.Empty className="px-3 py-6 text-soft">
              {search.isError
                ? "Search is not responding. Try again in a moment."
                : "Nothing found. Try fewer words, or a filter like from:maya or has:attachment."}
            </Command.Empty>
          )}
        </Command.List>
      )}
    </Command>
  );
}

/**
 * Only the mail of the last months is kept here. This looks through everything at the mail service,
 * brings in what fits, and then it is found like any other mail.
 */
function OlderMail({
  term,
  found,
  onFound,
}: {
  term: string;
  found: number;
  onFound: () => Promise<unknown>;
}) {
  const trpc = useTRPC();
  const { scope, boxes, only } = useDesk();
  const real = (only ? [only] : boxes).filter(isReal);
  const [looked, setLooked] = useState<string | null>(null);
  const look = useMutation(
    trpc.findOlder.mutationOptions({
      onSuccess: async ({ silent }) => {
        await onFound();
        setLooked(term);
        if (silent.length) toast(`${silent.join(" and ")} did not answer. Try again in a moment.`);
      },
      onError: (error) => toast(error.message),
    }),
  );
  if (!real.length || real.every((box) => box.importDays === 0)) return null;
  const names = [...new Set(real.map(serviceName))].join(" and ");
  if (looked === term)
    return (
      <p className="px-3 py-2 text-sm text-soft">
        {found ? `That is everything that fits best in ${names}.` : `${names} has nothing either.`}
      </p>
    );
  return (
    <Command.Item
      value="older"
      className="flex items-baseline gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-hover"
      disabled={look.isPending}
      onSelect={() => look.mutate({ query: term, ...scope })}
    >
      <span className="shrink-0 font-semibold">
        {look.isPending ? "Looking through all your mail" : "Look through all your mail"}
      </span>
      <span className="min-w-0 truncate text-soft">
        {look.isPending ? "This takes a few seconds" : `Also what is only in ${names}`}
      </span>
    </Command.Item>
  );
}

/**
 * Tasks that need the person, always in this one place. It never opens by itself and never moves
 * anything, so it can be left for later.
 */
function ForYouButton({ forYou }: { forYou: ForYou }) {
  const { open } = useDesk();
  const { asking, news, active } = forYou;
  const [task] = asking.length ? asking : news.length ? news : active;
  if (!task)
    return (
      <span aria-hidden="true" className="key mr-2 text-soft max-wide:hidden">
        /
      </span>
    );
  const loud = asking.length > 0;
  const words = loud
    ? asking.length > 1
      ? `${asking.length} need you`
      : "Needs you"
    : news.length
      ? news.length > 1
        ? `${news.length} finished`
        : news[0]?.status === "failed"
          ? "Did not finish"
          : "Finished"
      : "Working";
  return (
    <button
      type="button"
      title={task.title}
      aria-keyshortcuts="Q"
      className={
        loud
          ? "btn sheet mr-1 px-2.5 shadow-sheet hover:bg-(--p-hover)"
          : `btn btn-text px-2.5 ${news.length ? "font-semibold! text-ink!" : ""}`
      }
      onClick={() => open({ kind: "task", id: task.id })}
    >
      {!loud && !news.length && <Pulse />}
      <span aria-live="polite">{words}</span>
      <span aria-hidden="true" className="key max-wide:hidden">
        Q
      </span>
    </button>
  );
}
