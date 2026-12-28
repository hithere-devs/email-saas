import { Dialog } from "@base-ui/react/dialog";
import { ArrowLeft, MagnifyingGlass, Sparkle } from "@phosphor-icons/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { useEffect, useRef, useState } from "react";
import { personName, shortTime } from "@/lib/format";
import { readStream } from "@/lib/read-stream";
import { type SearchResult, useTRPC } from "@/lib/trpc";

export type Action = { name: string; keys?: string; run: () => void };

export function CommandBar({
  open,
  onOpenChange,
  actions,
  onOpenThread,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: Action[];
  onOpenThread: (id: string) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgb(10_20_45/0.45)]" />
        <Dialog.Popup className="fixed inset-x-3 top-3 z-50 mx-auto max-w-2xl overflow-hidden rounded-lg border bg-sheet shadow-lift sm:top-[12vh]">
          <Dialog.Title className="sr-only">Search, ask or run a command</Dialog.Title>
          <Contents
            actions={actions}
            onOpenThread={onOpenThread}
            close={() => onOpenChange(false)}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function useSettled(value: string, wait: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

function Contents({
  actions,
  onOpenThread,
  close,
}: {
  actions: Action[];
  onOpenThread: (id: string) => void;
  close: () => void;
}) {
  const trpc = useTRPC();
  const [text, setText] = useState("");
  const [question, setQuestion] = useState<string | null>(null);
  const term = text.trim();
  const settled = useSettled(term, 140);
  const { data: ai } = useQuery(
    trpc.server.queryOptions(undefined, { staleTime: Number.POSITIVE_INFINITY }),
  );
  const search = useQuery(
    trpc.search.queryOptions(
      { query: settled },
      { enabled: settled.length > 1, placeholderData: keepPreviousData },
    ),
  );
  const hits = term.length > 1 ? (search.data ?? []) : [];
  const words = term.toLowerCase().split(/\s+/);
  const matching = actions.filter((a) =>
    words.every((word) => a.name.toLowerCase().includes(word)),
  );
  const openThread = (id: string) => {
    close();
    onOpenThread(id);
  };

  if (question)
    return (
      <Answer question={question} onBack={() => setQuestion(null)} onOpenThread={openThread} />
    );

  return (
    <Command shouldFilter={false} loop label="Search, ask or run a command">
      <div className="flex items-center gap-3 border-b px-4">
        <MagnifyingGlass size={18} className="text-faded" />
        <Command.Input
          autoFocus
          value={text}
          onValueChange={setText}
          placeholder="Search mail, ask a question, or type a command"
          className="h-14 min-w-0 flex-1 bg-transparent outline-none placeholder:text-faded"
        />
      </div>
      <Command.List className="max-h-[60vh] overflow-y-auto p-1.5">
        {hits.length > 0 && (
          <Command.Group heading={<Heading>Mail</Heading>}>
            {hits.map((hit) => (
              <Command.Item
                key={hit.messageId}
                value={hit.messageId}
                className="popup-item items-baseline"
                onSelect={() => openThread(hit.threadId)}
              >
                <Hit hit={hit} />
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {ai?.chat && term.length > 2 && (
          <Command.Item value="ask" className="popup-item" onSelect={() => setQuestion(term)}>
            <Sparkle size={16} className="shrink-0 text-faded" />
            <span className="truncate">Ask your mail: "{term}"</span>
          </Command.Item>
        )}
        {matching.length > 0 && (
          <Command.Group heading={<Heading>Commands</Heading>}>
            {matching.map((action) => (
              <Command.Item
                key={action.name}
                value={action.name}
                className="popup-item"
                onSelect={() => {
                  close();
                  action.run();
                }}
              >
                {action.name}
                {action.keys && <span className="key ml-auto">{action.keys}</span>}
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {settled === term && !search.isFetching && (
          <Command.Empty className="px-3 py-8 text-center text-sm text-faded">
            {search.isError
              ? "Search is not responding. Try again in a moment."
              : "Nothing found. Try fewer words, or a filter like from:maya or has:attachment."}
          </Command.Empty>
        )}
      </Command.List>
    </Command>
  );
}

const Heading = ({ children }: { children: string }) => (
  <span className="block px-2.5 pt-2.5 pb-1 text-xs text-faded">{children}</span>
);

function Hit({ hit }: { hit: SearchResult }) {
  return (
    <>
      <span className="w-28 shrink-0 truncate text-faded">{personName(hit.from)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{hit.subject}</span>
        <span className="block truncate text-faded">{hit.excerpt}</span>
      </span>
      <span className="narrow shrink-0 text-faded">{shortTime(new Date(hit.sentAt))}</span>
    </>
  );
}

function Answer({
  question,
  onBack,
  onOpenThread,
}: {
  question: string;
  onBack: () => void;
  onOpenThread: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const [sources, setSources] = useState<SearchResult[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus();
    const abort = new AbortController();
    setText("");
    setBusy(true);
    readStream<SearchResult>(
      "/api/ask",
      { question },
      (event) => {
        if (event.type === "sources") setSources(event.sources);
        else if (event.type === "text") setText((t) => t + event.text);
        else setProblem(event.message);
      },
      abort.signal,
    )
      .catch((error: Error) => !abort.signal.aborted && setProblem(error.message))
      .finally(() => !abort.signal.aborted && setBusy(false));
    return () => abort.abort();
  }, [question]);

  const cited = new Set([...text.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1])));
  const shown = sources
    .map((source, index) => ({ source, number: index + 1 }))
    .filter(({ number }) => cited.has(number));
  return (
    <div className="p-2">
      <div className="flex items-center gap-1">
        <button
          ref={back}
          type="button"
          className="icon-button"
          aria-label="Back to search"
          onClick={onBack}
        >
          <ArrowLeft size={18} />
        </button>
        <h2 className="font-semibold">{question}</h2>
      </div>
      <div className="px-3 pt-2 pb-4 leading-relaxed" aria-live="polite" aria-busy={busy}>
        {text ? (
          <p className="whitespace-pre-wrap">{text}</p>
        ) : problem ? (
          <p className="text-stamp">{problem}</p>
        ) : (
          <p className="text-faded">Reading {sources.length || "your"} emails</p>
        )}
      </div>
      {shown.length > 0 && (
        <ul className="border-t pt-1.5" aria-label="Where this came from">
          {shown.map(({ source, number }) => (
            <li key={source.messageId}>
              <button
                type="button"
                className="popup-item items-baseline"
                onClick={() => onOpenThread(source.threadId)}
              >
                <span className="narrow text-faded">[{number}]</span>
                <Hit hit={source} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
