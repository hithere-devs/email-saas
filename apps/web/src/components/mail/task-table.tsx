import { DownloadSimple } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cellText, columnLabel, isActive, toCsv } from "@/lib/agent";
import { plural } from "@/lib/format";
import { go } from "@/lib/routes";
import { type Outgoing, type Task, useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { useDesk } from "./desk";
import { PageHead } from "./task-page";

/** All rows come at once. This is how many are put on the page at a time. */
const STEP = 150;
const MAX_ROWS = 2000;
type Row = { at: number; cells: Record<string, string> };
type Cell = { row: number; column: string };

const link = (words: string) => /^https?:\/\/\S+$/.test(words);
const host = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").split(/[/?#]/, 1)[0] ?? url;

/** A list the agent made. Any cell can be read whole, and the arrow keys move through it. */
export function TaskTable({
  task,
  name,
  onLeave,
}: {
  task: Task;
  name: string;
  onLeave: () => void;
}) {
  const trpc = useTRPC();
  const { view } = useDesk();
  const active = isActive(task.status);
  const { data, isError, refetch } = useQuery(
    trpc.taskList.queryOptions(
      { id: task.id, name, count: MAX_ROWS },
      {
        // A long list is asked for less often, because all of it comes each time.
        refetchInterval: (query) =>
          active ? ((query.state.data?.total ?? 0) > 300 ? 10_000 : 3000) : false,
      },
    ),
  );
  // The last rows it filled in arrive with the end of the work.
  const was = useRef(active);
  useEffect(() => {
    if (was.current && !active) refetch();
    was.current = active;
  }, [active, refetch]);

  const [words, setWords] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [here, setHere] = useState<Cell | null>(null);
  const [limit, setLimit] = useState(STEP);

  const all = useMemo<Row[]>(
    () =>
      data?.rows.map((row, at) => ({
        at,
        cells: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cellText(v)])),
      })) ?? [],
    [data],
  );
  const problems = useMemo(() => all.filter((row) => row.cells.problem?.trim()).length, [all]);
  // What went wrong stands next to the first column, and only when something did.
  const columns = useMemo(() => {
    const own = data?.columns.filter((column) => column !== "problem") ?? [];
    return problems ? [...own.slice(0, 1), "problem", ...own.slice(1)] : own;
  }, [data, problems]);
  const widths = useMemo(
    () => new Map(columns.map((column) => [column, widthOf(column, all)])),
    [columns, all],
  );
  const filter = words.trim().toLowerCase();
  const rows = useMemo(
    () =>
      all.filter(
        (row) =>
          !(onlyProblems && !row.cells.problem?.trim()) &&
          (!filter || Object.values(row.cells).some((text) => text.toLowerCase().includes(filter))),
      ),
    [all, filter, onlyProblems],
  );
  const shown = rows.slice(0, limit);
  const more = useCallback((end: HTMLElement | null) => {
    if (!end) return;
    const watch = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && setLimit((n) => n + STEP),
      { rootMargin: "600px" },
    );
    watch.observe(end);
    return () => watch.disconnect();
  }, []);

  const move = (down: number, right: number) => {
    const [firstRow] = shown;
    const [firstColumn] = columns;
    if (!firstRow || !firstColumn) return;
    if (!here) return setHere({ row: firstRow.at, column: firstColumn });
    const at = shown.findIndex((row) => row.at === here.row);
    const row = shown[Math.max(0, Math.min(shown.length - 1, at + down))] ?? firstRow;
    const across = columns.indexOf(here.column) + right;
    const column = columns[Math.max(0, Math.min(columns.length - 1, across))] ?? firstColumn;
    setHere({ row: row.at, column });
  };
  const free = view.kind === "context" || view.kind === "task";
  useKeys(
    free
      ? {
          ArrowDown: () => move(1, 0),
          j: () => move(1, 0),
          ArrowUp: () => move(-1, 0),
          k: () => move(-1, 0),
          ArrowRight: () => move(0, 1),
          ArrowLeft: () => move(0, -1),
          Escape: here && (() => setHere(null)),
        }
      : {},
    5,
  );

  const save = () => {
    const blob = new Blob([`\uFEFF${toCsv(data?.columns ?? [], data?.rows ?? [])}`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${name}.csv`;
    // Part of the page for a moment, so an installed app on an iPhone can catch it.
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (isError && !data)
    return (
      <div className="column grid justify-items-start gap-4 pt-16">
        <h1 className="flare text-3xl">This list did not load</h1>
        <button type="button" className="btn btn-go" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  const open = here && all[here.row];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHead title={columnLabel(name)} onLeave={onLeave}>
        <p className="mt-1.5 text-soft">
          {data ? plural(data.total, "row") : "Loading"}
          {active && ". It is still working on this"}
          {rows.length !== all.length && `, ${rows.length} shown`}
        </p>
      </PageHead>
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3 wide:pr-6 wide:pl-7">
        <input
          type="search"
          aria-label="Find in this list"
          placeholder="Find in this list"
          className="input min-h-9! max-w-[16rem] py-1! wide:text-base!"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            if (words) setWords("");
            else event.currentTarget.blur();
          }}
        />
        {problems > 0 && (
          <button
            type="button"
            aria-pressed={onlyProblems}
            className={clsx("btn", onlyProblems ? "btn-go" : "btn-line text-ember")}
            onClick={() => setOnlyProblems(!onlyProblems)}
          >
            {onlyProblems ? "Show all rows" : `${plural(problems, "row")} did not work`}
          </button>
        )}
        <button
          type="button"
          className="btn btn-text ml-auto"
          disabled={!data?.rows.length}
          onClick={save}
        >
          <DownloadSimple size={16} aria-hidden="true" /> Save as CSV
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t">
        <table className="w-max min-w-full table-fixed border-separate border-spacing-0 text-left">
          <colgroup>
            <col className="w-12" />
            {columns.map((column) => (
              <col key={column} style={{ width: `${widths.get(column)}rem` }} />
            ))}
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr>
              <th
                scope="col"
                className="border-b bg-page px-2 py-2 text-right font-normal wide:sticky wide:left-0"
              >
                <span className="sr-only">Row</span>
              </th>
              {columns.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className={clsx(
                    "truncate border-b bg-page px-3 py-2 font-semibold",
                    column === "problem" && "text-ember",
                    column === columns[0] && "wide:sticky wide:left-12 wide:border-r",
                  )}
                >
                  {columnLabel(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.at} className="group">
                <td className="border-b bg-page px-2 py-2 text-right align-top text-sm text-soft tabular-nums group-hover:bg-hover wide:sticky wide:left-0">
                  {row.at + 1}
                </td>
                {columns.map((column) => (
                  <CellView
                    key={column}
                    column={column}
                    lead={column === columns[0]}
                    text={row.cells[column] ?? ""}
                    here={here?.row === row.at && here.column === column}
                    onOpen={() => setHere({ row: row.at, column })}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {data && !rows.length && (
          <p className="px-7 py-6 text-soft">
            {all.length ? "No row has that in it." : "This list is empty."}
          </p>
        )}
        {rows.length > limit && <div ref={more} className="h-10" />}
      </div>
      {open && here && (
        <Whole
          key={`${here.row} ${here.column}`}
          row={open}
          cell={here}
          task={task}
          onClose={() => setHere(null)}
        />
      )}
    </div>
  );
}

/** Wide enough for what is usually in it. Long texts are read below the table. */
function widthOf(column: string, rows: Row[]) {
  // Most of these are empty, and the few that aren't are what someone looks for.
  if (column === "problem") return 16;
  if (column === "draft") return 9;
  const lengths = rows.slice(0, 200).map((row) => row.cells[column]?.length ?? 0);
  const usual = lengths.sort((a, b) => a - b)[Math.floor(lengths.length * 0.85)] ?? 0;
  return Math.max(6, Math.min(24, Math.max(column.length * 0.6 + 2.5, usual * 0.48 + 2)));
}

function CellView({
  column,
  lead,
  text,
  here,
  onOpen,
}: {
  column: string;
  /** The first column stays in view, because it says whose row this is. */
  lead: boolean;
  text: string;
  here: boolean;
  onOpen: () => void;
}) {
  const cell = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    if (here) cell.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [here]);
  const sources = column === "sources" ? text.split(/\s+/).filter(link) : [];
  return (
    <td
      ref={cell}
      className={clsx(
        "scroll-mt-11 scroll-mb-4 border-b p-0 align-top",
        lead ? "font-medium wide:sticky wide:left-12 wide:border-r" : "wide:scroll-ml-56",
        here ? "bg-field" : lead ? "bg-page group-hover:bg-hover" : "group-hover:bg-hover",
        column === "problem" && text && !here && "text-ember",
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-current={here || undefined}
        className="block size-full px-3 py-2 text-left -outline-offset-2"
        onClick={onOpen}
      >
        <span className="line-clamp-2 break-words">
          {column === "draft" && text
            ? "Read the draft"
            : sources.length
              ? sources.map(host).join(", ")
              : text}
        </span>
      </button>
    </td>
  );
}

/** One cell, whole, under the table, so the place in the table is not lost. */
function Whole({
  row,
  cell,
  task,
  onClose,
}: {
  row: Row;
  cell: Cell;
  task: Task;
  onClose: () => void;
}) {
  const { column } = cell;
  const text = row.cells[column] ?? "";
  const [name] = Object.values(row.cells);
  const urls = text.split(/\s+/).filter(Boolean);
  const isLinks = urls.length > 0 && urls.every(link);
  return (
    <section
      aria-label={`Row ${cell.row + 1}, ${columnLabel(column)}`}
      className="flex max-h-[45%] shrink-0 flex-col border-t"
    >
      <div className="flex items-center gap-2 py-1.5 pr-3 pl-4 wide:pl-7">
        <h2 className="min-w-0 flex-1 truncate" aria-live="polite">
          <span className="font-semibold">{columnLabel(column)}</span>
          <span className="text-soft">
            , row {cell.row + 1}
            {name && name !== text && `, ${name}`}
          </span>
        </h2>
        {text && column !== "draft" && (
          <button
            type="button"
            className="btn btn-text px-2"
            onClick={() =>
              navigator.clipboard.writeText(text).then(
                () => toast("Copied", { duration: 2000 }),
                () => toast("That was not copied."),
              )
            }
          >
            Copy
          </button>
        )}
        <button type="button" className="btn btn-text px-2" onClick={onClose}>
          Close{" "}
          <span aria-hidden="true" className="key max-wide:hidden">
            Esc
          </span>
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto px-4 pb-5 wide:px-7">
        {column === "draft" && text ? (
          <OpenDraft short={text} task={task} />
        ) : isLinks ? (
          <ul className="grid justify-items-start gap-1">
            {urls.map((url) => (
              <li key={url} className="max-w-full">
                <a className="link break-all" href={url} target="_blank" rel="noopener noreferrer">
                  {url}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p
            className={clsx(
              "max-w-[70ch] text-lg leading-normal break-words whitespace-pre-wrap",
              !text && "text-soft",
              column === "problem" && "text-ember",
            )}
          >
            {text || "Nothing in this one"}
          </p>
        )}
      </div>
    </section>
  );
}

/** The email that was written for a row. It can still be changed until it is sent. */
function OpenDraft({ short, task }: { short: string; task: Task }) {
  const trpc = useTRPC();
  const { open } = useDesk();
  const { data } = useQuery(trpc.outgoing.queryOptions({}));
  const draft = data?.find((row: Outgoing) => row.id.startsWith(short));
  if (!data) return null;
  if (!draft) return <p className="text-soft">This one has been sent, or its draft was deleted.</p>;
  if (draft.status === "queued" || draft.status === "sending")
    return (
      <p>
        "{draft.subject || "No subject"}" is on its way.{" "}
        <button type="button" className="link" onClick={() => go("drafts")}>
          See it in Drafts
        </button>
      </p>
    );
  // While the agent waits for a yes, the letter can be changed here but not sent past it.
  const edit = task.status === "asking" || isActive(task.status);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-lg font-semibold">{draft.subject || "No subject"}</p>
      <button
        type="button"
        className="btn btn-line"
        onClick={() => open({ kind: "write", draft, edit })}
      >
        Read or change it
      </button>
    </div>
  );
}
