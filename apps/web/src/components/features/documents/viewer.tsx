import { Dialog } from "@base-ui/react/dialog";
import { Copy, DownloadSimple, MagnifyingGlass, X } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { plural } from "@/lib/format";
import { useBackCloses } from "@/lib/phone";
import { useTRPCClient } from "@/lib/trpc";
import { useTaskActions } from "@/lib/use-tasks";
import { useDesk } from "../../mail/desk";
import type { Source } from "./look-inside";

type Client = ReturnType<typeof useTRPCClient>;
type Look = Awaited<ReturnType<Client["documents"]["look"]["mutate"]>>;
type Part = Awaited<ReturnType<Client["documents"]["parts"]["query"]>>[number];
type Match = Awaited<ReturnType<Client["documents"]["find"]["query"]>>["matches"][number];

const STEP = 5;

/** What is in a file: its words with their pages, or its sheets as tables. */
export function Viewer({
  source,
  name,
  onClose,
}: {
  source: Source;
  name: string;
  onClose: () => void;
}) {
  // The same function every time, so Back on a phone is only listened for once.
  const latest = useRef(onClose);
  latest.current = onClose;
  const close = useCallback(() => latest.current(), []);

  const client = useTRPCClient();
  const [again, setAgain] = useState(0);
  const { data, isPending, error } = useQuery({
    queryKey: ["document", source, again],
    queryFn: () => client.documents.look.mutate({ source, again: again > 0 }),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const problem = error?.message ?? data?.problem;
  const retry = () => setAgain((n) => n + 1);
  useBackCloses(true, close);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-(--shade)" />
        <Dialog.Popup
          className="page fixed inset-0 z-50 mx-auto max-wide:bottom-auto max-wide:h-[var(--seen,100dvh)] flex max-w-[72rem] flex-col outline-none wide:inset-6 wide:rounded-lg wide:shadow-lift"
          onKeyDown={(event) => {
            // The letter behind it listens to the same key.
            if (event.key !== "Escape") return;
            event.stopPropagation();
            onClose();
          }}
        >
          {data && !problem ? (
            <Inside key={data.id} data={data} source={source} onAgain={retry} onClose={onClose} />
          ) : (
            <>
              <header className="flex items-start gap-2 border-b py-3 pr-2 pl-5 wide:pl-7">
                <Dialog.Title className="min-w-0 flex-1 pt-1.5 text-lg font-semibold break-words">
                  {name}
                </Dialog.Title>
                <CloseButton />
              </header>
              <div className="px-5 pt-8 wide:px-7">
                {isPending ? (
                  <div role="status" aria-label="Reading the file" className="grid max-w-xl gap-4">
                    <p className="text-soft">Reading the file</p>
                    <span className="wait h-4 w-2/3" />
                    <span className="wait h-4 w-full" />
                    <span className="wait h-4 w-1/2" />
                  </div>
                ) : (
                  <div className="grid justify-items-start gap-4">
                    <p role="alert" className="max-w-[56ch] text-lg text-pretty">
                      {problem}
                    </p>
                    <span className="flex flex-wrap gap-2">
                      <button type="button" className="btn btn-go" onClick={retry}>
                        Try again
                      </button>
                      <Download source={source} name={name} words />
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const CloseButton = () => (
  <Dialog.Close className="btn-icon" aria-label="Close" title="Close (Esc)">
    <X size={17} weight="bold" />
  </Dialog.Close>
);

function Download({ source, name, words }: { source: Source; name: string; words?: boolean }) {
  const href =
    "fileId" in source ? `/api/files/${source.fileId}` : `/api/attachments/${source.attachmentId}`;
  return (
    <a
      className={words ? "btn btn-line" : "btn-icon"}
      href={href}
      download={name}
      aria-label={words ? undefined : "Download the file"}
      title="Download the file"
    >
      <DownloadSimple size={17} aria-hidden="true" />
      {words && "Download it instead"}
    </a>
  );
}

function Inside({
  data,
  source,
  onAgain,
  onClose,
}: {
  data: Look;
  source: Source;
  onAgain: () => void;
  onClose: () => void;
}) {
  const client = useTRPCClient();
  const { agent } = useDesk();
  const [term, setTerm] = useState("");
  const [searching, setSearching] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const tables = data.parts.some((part) => part.first !== null);
  const sheets = useMemo(
    () => [...new Set(tables ? data.parts.map((part) => part.name) : [])],
    [data, tables],
  );
  const [sheet, setSheet] = useState(sheets[0] ?? "");
  /** Where reading starts. A search result far down opens there, without loading all before it. */
  const [place, setPlace] = useState<{ from: number; row: number | null; at: number } | null>(null);

  const shown = tables ? data.parts.filter((part) => part.name === sheet) : data.parts;
  const start = shown[0]?.position ?? 0;
  const end = shown.at(-1)?.position ?? -1;
  const from = place ? Math.min(Math.max(place.from, start), Math.max(end, 0)) : start;

  const settled = useSettled(term.trim());
  const found = useQuery({
    queryKey: ["document-find", data.id, settled],
    queryFn: () => client.documents.find.query({ id: data.id, text: settled }),
    enabled: settled.length > 1,
  });
  const matches = settled.length > 1 ? found.data?.matches : undefined;
  const openMatch = (match: Match) => {
    if (tables) setSheet(match.name);
    setPlace({ from: match.position, row: match.row, at: Date.now() });
  };

  const copy = async () => {
    const pieces: string[] = [];
    for (let at = start; at <= end; at += 20) {
      const parts = await client.documents.parts.query({
        id: data.id,
        from: at,
        count: Math.min(20, end - at + 1),
      });
      for (const part of parts)
        pieces.push(
          part.rows
            ? part.rows
                .map((row) => row.map((c) => c.replace(/[\t\n]+/g, " ")).join("\t"))
                .join("\n")
            : part.text,
        );
    }
    await navigator.clipboard.writeText(pieces.join(tables ? "\n" : "\n\n"));
    toast(tables ? "The sheet is copied" : "The text is copied");
  };

  const rows = shown.reduce((sum, part) => sum + part.rows, 0);
  const size = tables
    ? plural(rows, "row")
    : data.total
      ? plural(data.total, data.kind === "slides" ? "slide" : "page")
      : null;
  return (
    <>
      <header className="border-b">
        <div className="flex items-start gap-1 pt-3 pr-2 pb-2 pl-5 wide:pl-7">
          <div className="min-w-0 flex-1 pt-1">
            <Dialog.Title className="text-lg font-semibold break-words">{data.name}</Dialog.Title>
            <p className="text-soft">
              {[size, data.subject && `from "${data.subject}"`].filter(Boolean).join(", ")}
            </p>
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Search in this file"
            aria-pressed={searching}
            title="Search in this file"
            onClick={() => {
              setSearching(!searching);
              setTerm("");
              if (!searching) requestAnimationFrame(() => field.current?.focus());
            }}
          >
            <MagnifyingGlass size={17} />
          </button>
          <button
            type="button"
            className="btn-icon"
            aria-label={tables ? "Copy this sheet" : "Copy the text"}
            title={tables ? "Copy this sheet" : "Copy the text"}
            onClick={() => copy().catch(() => toast("That could not be copied."))}
          >
            <Copy size={17} />
          </button>
          <Download source={source} name={data.name} />
          <CloseButton />
        </div>
        {searching && (
          <div className="px-5 pb-3 wide:px-7">
            <input
              ref={field}
              type="search"
              className="input"
              placeholder="Words in this file"
              aria-label="Words in this file"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && matches?.[0]) openMatch(matches[0]);
              }}
            />
            {matches && (
              <Matches
                matches={matches}
                more={Boolean(found.data?.more)}
                term={settled}
                onOpen={openMatch}
              />
            )}
          </div>
        )}
        {sheets.length > 1 && (
          <div
            role="tablist"
            aria-label="Sheets"
            className="flex gap-1 overflow-x-auto px-4 pb-2 [scrollbar-width:none] wide:px-6"
          >
            {sheets.map((one) => (
              <button
                key={one}
                type="button"
                role="tab"
                aria-selected={one === sheet}
                className={clsx("btn h-8 px-3", one === sheet ? "field" : "btn-text")}
                onClick={() => {
                  setSheet(one);
                  setPlace(null);
                }}
              >
                {one}
              </button>
            ))}
          </div>
        )}
        {(data.note || data.cut) && (
          <p className="px-5 pb-3 text-pretty text-soft wide:px-7">
            {data.note}
            {data.cut && (
              <>
                {data.note && " "}
                The file is larger than you chose to read, so its end is missing.{" "}
                <button type="button" className="link" onClick={onAgain}>
                  Read it again
                </button>{" "}
                after you raise the limits in the settings.
              </>
            )}
          </p>
        )}
      </header>
      <Parts
        key={`${data.id} ${from} ${place?.at ?? 0} ${sheet}`}
        id={data.id}
        from={from}
        end={end}
        row={place?.row ?? null}
        term={settled}
        onStart={from > start ? () => setPlace(null) : undefined}
      />
      {agent && <Ask data={data} source={source} onAsked={onClose} />}
    </>
  );
}

function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 200);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

function Matches({
  matches,
  more,
  term,
  onOpen,
}: {
  matches: Match[];
  more: boolean;
  term: string;
  onOpen: (match: Match) => void;
}) {
  return (
    <>
      <p aria-live="polite" className="pt-2 text-sm text-soft">
        {matches.length
          ? `${more ? "More than " : ""}${plural(matches.length, "place")}`
          : "Not in this file"}
      </p>
      {matches.length > 0 && (
        <ul className="-mx-2 max-h-44 overflow-y-auto">
          {matches.map((match, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the same words can stand in one place twice
            <li key={i}>
              <button
                type="button"
                className="flex min-h-9 w-full items-baseline gap-3 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                onClick={() => onOpen(match)}
              >
                <span className="shrink-0 text-sm text-soft">
                  {match.row
                    ? `${match.name ? `${match.name}, ` : ""}row ${match.row}`
                    : match.name}
                </span>
                <span className="min-w-0 truncate">
                  <Marked text={match.excerpt} term={term} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Shows the words that were searched for. */
function Marked({ text, term }: { text: string; term: string }) {
  if (term.length < 2) return text;
  const pieces: React.ReactNode[] = [];
  const low = text.toLowerCase();
  const wanted = term.toLowerCase();
  let at = 0;
  for (
    let hit = low.indexOf(wanted);
    hit >= 0 && pieces.length < 400;
    hit = low.indexOf(wanted, at)
  ) {
    pieces.push(text.slice(at, hit));
    at = hit + wanted.length;
    pieces.push(
      <mark key={hit} className="rounded-sm bg-field px-0.5 text-ink">
        {text.slice(hit, at)}
      </mark>,
    );
  }
  return [...pieces, text.slice(at)];
}

function Parts({
  id,
  from,
  end,
  row,
  term,
  onStart,
}: {
  id: string;
  from: number;
  end: number;
  row: number | null;
  term: string;
  onStart?: () => void;
}) {
  const client = useTRPCClient();
  const list = useInfiniteQuery({
    queryKey: ["document-parts", id, from, end],
    initialPageParam: from,
    queryFn: ({ pageParam }) =>
      client.documents.parts.query({
        id,
        from: pageParam,
        count: Math.max(1, Math.min(STEP, end - pageParam + 1)),
      }),
    getNextPageParam: (page) => {
      const next = (page.at(-1)?.position ?? end) + 1;
      return next <= end ? next : undefined;
    },
    enabled: end >= from,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const box = useRef<HTMLElement>(null);
  const last = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    if (!hasNextPage || !last.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && !isFetchingNextPage && fetchNextPage(),
      { root: box.current, rootMargin: "800px" },
    );
    observer.observe(last.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const parts = list.data?.pages.flat() ?? [];
  const ready = parts.length > 0;
  useEffect(() => {
    if (ready && row)
      box.current?.querySelector(`[data-row="${row}"]`)?.scrollIntoView({ block: "center" });
  }, [ready, row]);
  return (
    <section
      ref={box}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard has to be able to scroll it
      tabIndex={0}
      aria-label="Contents"
      className="min-h-0 flex-1 overflow-auto outline-none"
    >
      {onStart && (
        <button
          type="button"
          className="btn btn-text sticky left-0 mx-3 mt-2 wide:mx-5"
          onClick={onStart}
        >
          Go to the start
        </button>
      )}
      {list.isPending && end >= from ? (
        <div className="grid max-w-xl gap-4 p-7">
          <span className="wait h-4 w-2/3" />
          <span className="wait h-4 w-full" />
        </div>
      ) : list.isError ? (
        <p role="alert" className="p-7">
          {list.error.message}
        </p>
      ) : parts[0]?.rows ? (
        <Table parts={parts} row={row} term={term} />
      ) : (
        <div className="mx-auto max-w-[46rem] px-5 pt-5 pb-10 wide:px-7">
          {parts.map((part) => (
            <section
              key={part.position}
              className={part.name ? "border-t pt-4 pb-8 first:border-t-0" : "pb-4"}
            >
              {part.name && <h3 className="pb-2 text-sm font-semibold text-soft">{part.name}</h3>}
              <p className="letter whitespace-pre-wrap">
                {part.text ? (
                  <Marked text={part.text} term={term} />
                ) : (
                  <span className="text-soft">Nothing to read on this page</span>
                )}
              </p>
            </section>
          ))}
        </div>
      )}
      {hasNextPage && (
        <div ref={last} className="sticky left-0 p-6 text-soft">
          Loading more
        </div>
      )}
    </section>
  );
}

function Table({ parts, row: wanted, term }: { parts: Part[]; row: number | null; term: string }) {
  const width = Math.max(1, ...parts.flatMap((part) => (part.rows ?? []).map((row) => row.length)));
  const columns = Array.from({ length: width }, (_, i) => i);
  return (
    <table className="border-separate border-spacing-0 pr-5 pb-8">
      <tbody>
        {parts.flatMap((part) =>
          (part.rows ?? []).map((row, i) => {
            const number = (part.first ?? 1) + i;
            const head = number === 1;
            const cell = clsx(
              "max-w-[22rem] truncate border-b px-3 py-1.5 text-left align-top",
              head && "sticky top-0 z-10 bg-page font-semibold",
              number === wanted && "bg-field",
            );
            return (
              <tr key={number} data-row={number}>
                <th
                  scope="row"
                  className={clsx(
                    "sticky left-0 z-10 min-w-12 border-r border-b bg-page px-3 py-1.5 text-right text-sm font-normal text-soft",
                    head && "top-0 z-20!",
                  )}
                >
                  {number}
                </th>
                {columns.map((column) => {
                  const text = row[column] ?? "";
                  return head ? (
                    <th key={column} scope="col" className={cell} title={text}>
                      <Marked text={text} term={term} />
                    </th>
                  ) : (
                    <td key={column} className={cell} title={text.length > 30 ? text : undefined}>
                      <Marked text={text} term={term} />
                    </td>
                  );
                })}
              </tr>
            );
          }),
        )}
      </tbody>
    </table>
  );
}

const quick = ["Sum it up", "What do I have to do?", "Anything unusual in it?"];

/** Hands the question to the agent, which can read all of the file and work with it. */
function Ask({ data, source, onAsked }: { data: Look; source: Source; onAsked: () => void }) {
  const { start } = useTaskActions();
  const [text, setText] = useState("");
  const ask = (question: string) => {
    if (!question.trim() || start.isPending) return;
    start.mutate(
      {
        text:
          "fileId" in source
            ? question.trim()
            : `${question.trim()}\n\nThis is about the file "${data.name}" in my mail (file ID ${source.attachmentId.slice(0, 8)}).`,
        fileIds: "fileId" in source ? [source.fileId] : undefined,
        mailboxId: data.mailboxId ?? undefined,
      },
      { onSuccess: onAsked },
    );
  };
  return (
    <form
      className="field border-t px-5 pt-3 pb-[max(0.75rem,var(--floor))] wide:rounded-b-lg wide:px-7"
      onSubmit={(event) => {
        event.preventDefault();
        ask(text);
      }}
    >
      <div className="flex items-center gap-2">
        <input
          className="input"
          placeholder="Ask about this file"
          aria-label="Ask about this file"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="btn btn-go" disabled={!text.trim() || start.isPending}>
          Ask
        </button>
      </div>
      {!text && (
        <div className="-ml-2.5 flex flex-wrap pt-1">
          {quick.map((question) => (
            <button
              key={question}
              type="button"
              className="btn btn-text px-2.5 last:max-wide:hidden"
              disabled={start.isPending}
              onClick={() => ask(question)}
            >
              {question}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}
