import { MagnifyingGlass } from "@phosphor-icons/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { useEffect, useRef, useState } from "react";
import { personName, shortTime } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useDesk } from "./desk";
import { MailboxTag } from "./mailbox";

export type Action = { name: string; keys?: string; run: () => void };

function useSettled(value: string, wait: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

/** A sentence is for the assistant. A word or two is a search. */
const soundsLikeTalk = (term: string) => /\?$/.test(term) || term.split(/\s+/).length > 3;

/** One box for finding mail, running a command, and telling the assistant what to do. */
export function Search({
  actions,
  hasTalk,
  onOpenThread,
  onAsk,
  children,
}: {
  actions: Action[];
  /** There is a conversation with the assistant to go back to. */
  hasTalk: boolean;
  onOpenThread: (id: string) => void;
  onAsk: (text: string) => void;
  children: React.ReactNode;
}) {
  const trpc = useTRPC();
  const { ai, view, open, close, scope } = useDesk();
  const active = view.kind === "search";
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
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
  const ask = ai && term.length > 2 && (
    <Command.Item
      key="ask"
      value="ask"
      className="flex items-baseline gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-hover"
      onSelect={() => onAsk(term)}
    >
      <span className="shrink-0 font-semibold">Ask or tell</span>
      <span className="min-w-0 truncate text-soft">{term}</span>
    </Command.Item>
  );
  const talkFirst = soundsLikeTalk(term);
  // Results arrive a moment after the words, so the best one is chosen again when they do.
  const best =
    (talkFirst && ai ? "ask" : null) ?? hits[0]?.messageId ?? (ask ? "ask" : matching[0]?.name);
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
      <div
        className={`flex h-14 shrink-0 items-center gap-1 pr-3 pl-4 max-wide:order-last wide:pr-5 wide:pl-6 ${
          view.kind !== "context" && !active ? "max-wide:hidden" : ""
        }`}
      >
        <MagnifyingGlass size={16} className="shrink-0 text-soft" aria-hidden="true" />
        <Command.Input
          ref={input}
          value={text}
          onValueChange={setText}
          onFocus={() => !active && open({ kind: "search" })}
          placeholder={ai ? "Search, ask or tell" : "Search or run a command"}
          className="h-10 min-w-0 flex-1 bg-transparent pl-1.5 text-lg outline-none"
        />
        {active ? (
          <button type="button" className="btn btn-text" onClick={close}>
            Close{" "}
            <span aria-hidden="true" className="key max-wide:hidden">
              Esc
            </span>
          </button>
        ) : (
          <>
            <span aria-hidden="true" className="key mr-2 text-soft max-wide:hidden">
              /
            </span>
            {children}
          </>
        )}
      </div>
      {active && (
        <Command.List className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-4 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-4 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:text-soft">
          {hasTalk && !term && (
            <Command.Item
              value="talk"
              className="rounded-md px-3 py-2 font-semibold data-[selected=true]:bg-hover"
              onSelect={() => open({ kind: "assistant" })}
            >
              Go back to the assistant
            </Command.Item>
          )}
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
          {!talkFirst && ask}
          {matching.length > 0 && (
            <Command.Group heading="Commands">
              {matching.map((action) => (
                <Command.Item
                  key={action.name}
                  value={action.name}
                  className="flex items-center rounded-md px-3 py-1.5 data-[selected=true]:bg-hover"
                  onSelect={() => {
                    close();
                    action.run();
                  }}
                >
                  {action.name}
                  {action.keys && (
                    <span aria-hidden="true" className="key ml-auto text-soft">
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
