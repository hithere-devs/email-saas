import { Menu } from "@base-ui/react/menu";
import { CaretRight, Check, DotsThree, Table } from "@phosphor-icons/react";
import clsx from "clsx";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type Block,
  blocksOf,
  changesMade,
  columnLabel,
  isActive,
  isRemark,
  noteOf,
  readAnswer,
  refusedWords,
  repeats,
  wasSentBack,
  workSummary,
} from "@/lib/agent";
import { coming, fileSize, plural } from "@/lib/format";
import { go, openTaskPage, useRoute } from "@/lib/routes";
import type { Call, MailFile, Task, TaskEvent } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { useKeys } from "@/lib/use-keys";
import { useTask, useTaskActions } from "@/lib/use-tasks";
import { canSpeak, speak, stopSpeaking, wasSpoken } from "@/lib/voice";
import { AnswerLines, MailLinks, namedMail } from "./answer-lines";
import { ApprovalCard, Decide, type Limits } from "./approval";
import { useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { SayField } from "./say-field";

/** Something that is happening right now. */
export const Pulse = () => (
  <span className="wait inline-block size-2 shrink-0 rounded-[1px] bg-go" aria-hidden="true" />
);

/** The state of a task in the words a person would use. */
export function stateOf(task: Pick<Task, "status" | "startAt" | "repeat">) {
  switch (task.status) {
    case "asking":
      return "Needs your answer";
    case "ready":
      return "Starts in a moment";
    case "working":
      return "Working";
    case "planned": {
      const start = task.startAt ? `Starts ${coming(task.startAt)}` : "Planned";
      return task.repeat ? `${start}, then ${repeats[task.repeat]}` : start;
    }
    case "failed":
      return "Did not finish";
    case "stopped":
      return "Stopped";
    default:
      return "Done";
  }
}

type PanelProps = {
  id: string;
  /** Something else can be on top of it for a moment. */
  shown: boolean;
  onChanged: () => void;
  onOpenThread: (id: string) => void;
};

/** One task: what was asked, what the agent does about it, and where it needs you. */
export function TaskPanel({ id, shown, onChanged, onOpenThread }: PanelProps) {
  const { close } = useDesk();
  const { page } = useRoute();
  const { data: task, isError } = useTask(id);
  // What the agent files or writes shows up in the mail next to it.
  const made = task ? changesMade(task) : null;
  const before = useRef(made);
  useEffect(() => {
    if (before.current !== null && made !== null && made > before.current) onChanged();
    before.current = made;
  }, [made, onChanged]);
  useKeys(shown ? { Escape: close } : {}, 3);
  return (
    <section
      aria-label="Task"
      hidden={!shown}
      className="flex min-h-0 flex-1 flex-col"
      data-task={id}
    >
      {task ? (
        <Loaded task={task} keys={shown} onOpenThread={onOpenThread} hint={!page} />
      ) : (
        <>
          <div className="flex items-center justify-end px-3 pt-1 wide:px-5">
            <CloseButton hint />
          </div>
          {isError && !task ? (
            <div className="grid justify-items-start gap-3 px-8 pt-2 wide:px-10">
              <h2 className="flare text-2xl">This task is not here any more</h2>
              <button
                type="button"
                className="btn btn-line"
                onClick={() => go("tasks", null, { alone: true })}
              >
                See all tasks
              </button>
            </div>
          ) : (
            <div className="grid gap-3 px-8 pt-3 wide:px-10" role="status" aria-label="Loading">
              <span className="wait h-6 w-2/3" />
              <span className="wait h-4 w-1/2" />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function CloseButton({ hint }: { hint: boolean }) {
  const { close } = useDesk();
  return (
    <button type="button" className="btn btn-text px-2" onClick={close}>
      Close
      {hint && (
        <span aria-hidden="true" className="key max-wide:hidden">
          Esc
        </span>
      )}
    </button>
  );
}

function Loaded({
  task,
  keys,
  hint,
  onOpenThread,
}: {
  task: Task;
  keys: boolean;
  /** Esc closes the panel, unless a page of this task is open. That closes first. */
  hint: boolean;
  onOpenThread: (id: string) => void;
}) {
  const { stop, remove } = useTaskActions();
  const { close } = useDesk();
  const voice = useFeature("voice").feature?.settings;
  const title = useRef<HTMLHeadingElement>(null);
  const active = isActive(task.status);
  const blocks = blocksOf(task.events);
  const asking = blocks.flatMap((block) => (block.kind === "asking" ? [block.call] : []));
  const [question] = asking;
  // The title is how the request begins, so the whole request stands there and is not said twice.
  const [first] = task.events;
  const begins = task.title.replace(/\.{3}$/, "");
  const request = first?.kind === "person" && first.text.trim().startsWith(begins) ? first : null;
  const flow = blocks.filter((block) => block.kind !== "asking" && block.id !== request?.id);
  const [secret, setSecret] = useState("");
  const [limits, setLimits] = useState<Limits>({});
  useSpokenAnswer(task);
  const scroll = useReading(question?.id);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      <div className="flex min-h-10 items-center gap-0.5 pt-1 pr-3 pl-8 wide:pr-5 wide:pl-10">
        <p
          aria-live="polite"
          className={clsx(
            "flex min-w-0 flex-1 items-center gap-2 text-pretty",
            task.status === "asking" ? "font-semibold" : "text-soft",
            task.status === "failed" && "font-semibold text-ember!",
          )}
        >
          {active && <Pulse />}
          {task.status === "planned" ? "Planned" : stateOf(task)}
          {task.mailboxId && <MailboxTag id={task.mailboxId} />}
        </p>
        {(active || task.status === "asking" || task.status === "planned") && (
          <button
            type="button"
            className="btn btn-text px-2 text-ink"
            disabled={stop.isPending}
            onClick={() => stop.mutate(task.id)}
          >
            {task.status === "planned" ? "Cancel it" : "Stop"}
          </button>
        )}
        <Menu.Root>
          <Menu.Trigger className="btn-icon" aria-label="More about this task">
            <DotsThree size={18} weight="bold" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={6} align="end" className="z-50">
              <Menu.Popup className="popup">
                <Menu.Item className="popup-item" onClick={() => go("tasks")}>
                  See all tasks
                </Menu.Item>
                {canSpeak() && lastAnswer(task) && (
                  <Menu.Item
                    className="popup-item"
                    onClick={() => speak(lastAnswer(task), voice ?? { language: "auto", speed: 1 })}
                  >
                    Read the answer out loud
                  </Menu.Item>
                )}
                <Menu.Item
                  className="popup-item"
                  onClick={() => {
                    close();
                    remove.mutate(task.id);
                  }}
                >
                  {active || task.status === "asking"
                    ? "Stop and delete this task"
                    : "Delete this task"}
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <CloseButton hint={hint} />
      </div>
      <div className="px-8 pb-2 wide:px-10">
        <Words
          ref={title}
          text={request?.text.trim() ?? task.title}
          lines={3}
          className="outline-none"
        />
        <FileLinks files={request?.files ?? []} />
      </div>
      <Plan steps={task.plan} ended={!active && task.status !== "asking"} />

      <div
        ref={scroll.box}
        onScroll={scroll.onScroll}
        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-2 pb-4 wide:px-6"
      >
        <div ref={scroll.content} className="flex grow flex-col gap-4 *:min-w-0 *:shrink-0">
          {flow.map((block, i) => (
            <BlockView
              key={block.id}
              block={block}
              remark={isRemark(flow, i)}
              task={task}
              live={active && i === flow.length - 1 && !task.writing}
              onOpenThread={onOpenThread}
            />
          ))}
          {active && task.writing.trim() && (
            <div className="px-4" data-start aria-busy="true">
              <AnswerLines
                text={task.writing.trim()}
                sources={task.sources}
                numbers={numbersOf(task.writing, task.sources)}
                onOpenThread={onOpenThread}
              />
            </div>
          )}
          {task.status === "planned" && <p className="px-4 text-lg">{stateOf(task)}.</p>}
          {active && <Now task={task} />}
          <Made task={task} />
          <UndoAll task={task} />
          {task.status === "failed" && <Failed task={task} />}
          {question && (
            // Next to its buttons, however tall the screen is.
            <div key={question.id} data-start className="arrive mt-auto pt-1">
              <ApprovalCard
                call={question}
                taskId={task.id}
                secret={secret}
                onSecret={setSecret}
                limits={limits}
                onLimits={setLimits}
                outside={task.outside}
                onOpenThread={onOpenThread}
                keys={keys}
              />
            </div>
          )}
        </div>
      </div>
      <Foot
        task={task}
        question={question}
        waiting={asking.length}
        secret={secret}
        limits={limits}
        keys={keys}
        onSaid={() => title.current?.focus({ preventScroll: true })}
      />
    </>
  );
}

/**
 * Follows the work as it grows, but never past the start of an answer or a question, because
 * reading begins there. Scrolling up by hand ends it until the end is in view again.
 */
function useReading(question: string | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const goal = useCallback(() => {
    const el = box.current;
    if (!el) return 0;
    const end = el.scrollHeight - el.clientHeight;
    const start = [...el.querySelectorAll<HTMLElement>("[data-start]")].at(-1);
    return Math.max(0, start ? Math.min(end, start.offsetTop - 8) : end);
  }, []);
  const go = useCallback(() => {
    if (follow.current && box.current) box.current.scrollTop = goal();
  }, [goal]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new question always comes into view
  useLayoutEffect(() => {
    follow.current = true;
    go();
  }, [question, go]);
  useEffect(() => {
    // The foot grows and shrinks with what is asked, so both sizes count.
    const watch = new ResizeObserver(go);
    for (const el of [box.current, content.current]) if (el) watch.observe(el);
    return () => watch.disconnect();
  }, [go]);
  const onScroll = () => {
    const el = box.current;
    if (el) follow.current = el.scrollTop >= goal() - 48;
  };
  return { box, content, onScroll };
}

const numbersOf = (text: string, sources: Task["sources"]) =>
  new Map(namedMail(text, sources).map((source, i) => [source.ref, i + 1]));

/** The steps it set itself. A long plan shows where it is, and the rest on request. */
function Plan({ steps, ended }: { steps: Task["plan"]; ended: boolean }) {
  const [all, setAll] = useState(false);
  if (!steps.length) return null;
  const done = steps.filter((s) => s.state === "done").length;
  const short = steps.length <= 4 && !ended;
  const at = steps.findIndex((s) => s.state !== "done");
  const shown =
    short || all ? steps : ended ? [] : steps.slice(at < 0 ? steps.length : at).slice(0, 2);
  const rest = steps.length - done - shown.filter((s) => s.state !== "done").length;
  return (
    <div className="mx-4 mb-1 border-b px-4 pb-3 wide:mx-6">
      {!short && (
        <button
          type="button"
          aria-expanded={all}
          className="-mx-1 flex items-center gap-1.5 rounded-sm px-1 py-0.5 text-soft hover:text-ink"
          onClick={() => setAll(!all)}
        >
          <CaretRight
            size={11}
            weight="bold"
            aria-hidden="true"
            className={clsx("transition-transform", all && "rotate-90")}
          />
          {done === steps.length
            ? `All ${done} steps done`
            : `${done} of ${steps.length} steps done`}
        </button>
      )}
      {shown.length > 0 && (
        <ol className="grid gap-1 pt-0.5" aria-label="The plan">
          {shown.map((step, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: steps have no other name, and two can be equal
              key={`${step.text} ${i}`}
              className={clsx(
                "flex items-start gap-2.5",
                step.state === "doing" && !ended ? "font-semibold" : "text-soft",
                // A phone has room for the step it is on.
                !short && !all && i > 0 && "max-wide:hidden",
              )}
            >
              <span className="mt-[0.4em] grid size-2.5 shrink-0 place-items-center">
                {step.state === "done" ? (
                  <Check size={11} weight="bold" aria-label="Done" />
                ) : step.state === "doing" && !ended ? (
                  <Pulse />
                ) : (
                  <span className="size-2 rounded-[1px] border border-current" aria-hidden="true" />
                )}
              </span>
              <span className="min-w-0 text-pretty break-words">{step.text}</span>
            </li>
          ))}
          {!short && !all && rest > 0 && (
            <li className="pl-5 text-soft max-wide:hidden">and {rest} more</li>
          )}
        </ol>
      )}
    </div>
  );
}

function BlockView({
  block,
  remark,
  task,
  live,
  onOpenThread,
}: {
  block: Block;
  /** Said on the way to the answer. */
  remark: boolean;
  task: Task;
  live: boolean;
  onOpenThread: (id: string) => void;
}) {
  switch (block.kind) {
    case "person":
      return <Said event={block.event} />;
    case "agent": {
      const { text } = block.event;
      const { sources } = task;
      return (
        <div
          className={clsx("px-4", remark && "text-soft [&_.letter]:text-base")}
          data-start={remark ? undefined : true}
        >
          <AnswerLines
            text={text}
            sources={sources}
            numbers={numbersOf(text, sources)}
            onOpenThread={onOpenThread}
          />
          {!remark && <MailLinks mail={namedMail(text, sources)} onOpenThread={onOpenThread} />}
        </div>
      );
    }
    case "note":
      return <p className="px-4 text-pretty text-soft">{block.event.text}</p>;
    case "work":
      return <Work calls={block.calls} live={live} />;
    case "decided":
      return <Decided call={block.call} />;
    default:
      return null;
  }
}

/** What the person said, whole on request. It is the one bold voice on your side. */
function Words({
  ref,
  text,
  lines,
  className,
}: {
  ref?: React.Ref<HTMLHeadingElement>;
  text: string;
  lines: 3 | 6;
  className?: string;
}) {
  const [all, setAll] = useState(false);
  const long = text.length > lines * 55 || text.split("\n").length > lines;
  return (
    <>
      <h2
        ref={ref}
        tabIndex={-1}
        className={clsx(
          "text-lg leading-snug font-semibold break-words whitespace-pre-wrap",
          long && !all && (lines === 3 ? "line-clamp-3" : "line-clamp-6"),
          all && "max-h-[35vh] overflow-y-auto",
          className,
        )}
      >
        {text}
      </h2>
      {long && (
        <button type="button" className="link mt-1" onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all of it"}
        </button>
      )}
    </>
  );
}

const FileLinks = ({ files }: { files: MailFile[] }) =>
  files.length > 0 && (
    <ul className="mt-1.5 grid gap-1">
      {files.map((file) => (
        <li key={file.id} className="flex gap-2">
          <a className="link min-w-0 truncate" href={`/api/files/${file.id}`} download>
            {file.name}
          </a>
          <span className="shrink-0 text-soft">{fileSize(file.size)}</span>
        </li>
      ))}
    </ul>
  );

const Said = ({ event }: { event: TaskEvent }) => (
  <div className="px-4" data-start>
    <Words text={event.text} lines={6} className="outline-none" />
    <FileLinks files={event.files} />
  </div>
);

const KEEP = 4;

/** Quiet lines for what it does by itself. Finished work folds into one sentence. */
function Work({ calls, live }: { calls: Call[]; live: boolean }) {
  const [all, setAll] = useState(false);
  const few = calls.length <= (live ? KEEP : 2);
  const shown = all || few ? calls : live ? calls.slice(-KEEP + 1) : [];
  const failed = calls.filter((c) => c.state === "failed" && !wasSentBack(c)).length;
  return (
    <div className="grid justify-items-start gap-1 px-4 text-soft">
      {!few && (
        <button
          type="button"
          aria-expanded={all}
          className="-mx-1 flex items-start gap-1.5 rounded-sm px-1 text-left hover:text-ink"
          onClick={() => setAll(!all)}
        >
          <CaretRight
            size={11}
            weight="bold"
            aria-hidden="true"
            className={clsx("mt-[0.35em] shrink-0 transition-transform", all && "rotate-90")}
          />
          <span className="text-pretty">
            {live
              ? `${calls.length - shown.length || calls.length} earlier steps`
              : workSummary(calls)}
            {!live && failed > 0 && `. ${plural(failed, "step")} did not work`}
          </span>
        </button>
      )}
      {shown.length > 0 && (
        <ul className={clsx("grid w-full gap-1", !few && "pl-[1.1rem]")}>
          {shown.map((call) => (
            <Line key={call.id} call={call} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Line({ call }: { call: Call }) {
  const [open, setOpen] = useState(false);
  const { progress, state, output } = call;
  const working = state === "working" || state === "ready";
  const words = (
    <>
      <span className="min-w-0 break-words">{call.label}</span>
      {working && progress && progress.total > 0 && (
        <span className="ml-auto shrink-0 font-medium text-ink">
          {progress.done} of {progress.total}
        </span>
      )}
      {state === "failed" && (
        <span className="shrink-0 font-medium text-ink">
          {wasSentBack(call) ? "sent back by the second reader" : "did not work"}
        </span>
      )}
      {state === "refused" && <span className="shrink-0">stopped</span>}
    </>
  );
  return (
    <li className="min-w-0">
      {working ? (
        <span className="flex items-baseline gap-2 font-medium text-ink">
          <span className="self-center">
            <Pulse />
          </span>
          {words}
        </span>
      ) : output ? (
        <button
          type="button"
          aria-expanded={open}
          title="See what came back"
          className="flex max-w-full items-baseline gap-2 rounded-sm text-left hover:text-ink"
          onClick={() => setOpen(!open)}
        >
          {words}
        </button>
      ) : (
        <span className="flex items-baseline gap-2">{words}</span>
      )}
      {working && progress && progress.total > 1 && (
        <span
          className="mt-1.5 mb-1 ml-4 block h-1 overflow-hidden rounded-[1px] bg-line"
          aria-hidden="true"
        >
          <span
            className="block h-full bg-go transition-[width] duration-500"
            style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
          />
        </span>
      )}
      {open && (
        <p className="mt-1 mb-1.5 max-h-60 overflow-y-auto rounded-md bg-hover px-3 py-2 text-sm break-words whitespace-pre-wrap text-ink">
          {output}
        </p>
      )}
    </li>
  );
}

/** A decision stays as one line, so it is clear afterwards what was allowed. */
function Decided({ call }: { call: Call }) {
  const { tool, state, label, output, progress } = call;
  if (tool === "ask_person") {
    const said = output && output !== "They answered in the next message." ? output : null;
    return (
      <div className="px-4" data-start>
        <p className="text-pretty text-soft">{label}</p>
        {said && <p className="text-lg leading-snug font-semibold">{said}</p>}
      </div>
    );
  }
  const working = state === "ready" || state === "working";
  const note = state === "refused" ? noteOf(output) : null;
  return (
    <div className="px-4" data-start>
      <p className="text-pretty">
        <span className="font-semibold">
          {state === "refused" ? refusedWords(output) : "You said yes: "}
        </span>
        {label}
      </p>
      {note && <p className="text-lg leading-snug font-semibold whitespace-pre-wrap">{note}</p>}
      {working && (
        <p className="mt-0.5 flex items-center gap-2 font-medium">
          <Pulse /> Doing it now
          {progress && progress.total > 0 && `, ${progress.done} of ${progress.total}`}
        </p>
      )}
      {state === "failed" && (
        <p className="mt-0.5 font-medium text-pretty text-ember">It did not work. {output}</p>
      )}
    </div>
  );
}

/** What is going on while there is nothing else to see. A local model can need a minute. */
function Now({ task }: { task: Task }) {
  const last = task.events.at(-1);
  const busy = last?.call && (last.call.state === "working" || last.call.state === "ready");
  const mark = `${task.status} ${last?.id} ${last?.call?.state} ${Boolean(task.writing)}`;
  const [seconds, setSeconds] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every new step starts the count again
  useEffect(() => {
    setSeconds(0);
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [mark]);
  // The line at the top already says that it starts in a moment.
  const early = task.status === "ready" && seconds < 8;
  if (busy || early || (task.status === "working" && task.writing.trim())) return null;
  return (
    <p className="flex items-baseline gap-2 px-4 font-medium">
      <span className="self-center">
        <Pulse />
      </span>
      <span>
        {task.status === "ready" ? "Waiting for its turn" : "Thinking about the next step"}
        {seconds >= 15 && (
          <span className="font-normal text-soft">
            , {seconds} seconds. This can take a minute.
          </span>
        )}
      </span>
    </p>
  );
}

/** What came out of it: lists to look through, mail on its way, and where to undo things. */
function Made({ task }: { task: Task }) {
  const { tables, mail } = task;
  const { page } = useRoute();
  const { stop } = useTaskActions();
  const count = (...statuses: string[]) =>
    mail.reduce((sum, m) => sum + (statuses.includes(m.status) ? m.count : 0), 0);
  const waiting = count("queued", "sending");
  const sent = count("sent");
  const failed = count("failed");
  const last = mail.find((m) => m.status === "queued")?.next;
  const lines = [
    waiting > 0 &&
      `${plural(waiting, "email")} still to leave${last ? `, ${waiting > 1 ? "the last one " : ""}${coming(last)}` : ""}.`,
    sent > 0 && `${plural(sent, "email")} sent.`,
  ].filter(Boolean);
  const did = (...tools: string[]) =>
    task.events.some((e) => e.call?.state === "done" && tools.includes(e.call.tool));
  // While it works or asks, these would only be in the way.
  const over = !isActive(task.status) && task.status !== "asking";
  const links = over
    ? [
        did("file_mail") && { name: "See what it filed, or undo it", to: "autopilot" as const },
        did("make_rule") && { name: "See the rule under Rules", to: "autopilot" as const },
        did("write_drafts", "drafts_from_list") &&
          !waiting && { name: "See what it wrote in Drafts", to: "drafts" as const },
      ].filter((link) => link !== false)
    : [];
  if (!tables.length && !lines.length && !failed && !links.length) return null;
  return (
    <div className="grid gap-3">
      {tables.length > 0 && (
        <ul className="grid gap-1.5">
          {tables.map((table) => (
            <li key={table.name}>
              <button
                type="button"
                aria-current={page?.list === table.name || undefined}
                className="page flex w-full items-center gap-3 rounded-lg px-4 py-2.5 text-left shadow-sheet hover:bg-(--p-hover)"
                onClick={() => openTaskPage(task.id, { list: table.name })}
              >
                <Table size={17} className="shrink-0 text-soft" aria-hidden="true" />
                <span className="min-w-0 truncate font-semibold">{columnLabel(table.name)}</span>
                <span className="ml-auto shrink-0 text-soft">{plural(table.rows, "row")}</span>
                <CaretRight size={13} className="shrink-0 text-soft" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(lines.length > 0 || failed > 0) && (
        <p className="px-4 text-pretty">
          {lines.join(" ")}{" "}
          {failed > 0 && (
            <span className="font-medium text-ember">
              {plural(failed, "email")} could not be sent.{" "}
            </span>
          )}
          {(waiting > 0 || failed > 0) && (
            <button
              type="button"
              className="link"
              onClick={() => go("drafts", null, { alone: true })}
            >
              See them in Drafts
            </button>
          )}
          {waiting > 0 && !isActive(task.status) && (
            <button
              type="button"
              className="link ml-4"
              disabled={stop.isPending}
              onClick={() => stop.mutate(task.id)}
            >
              {waiting === 1 ? "Stop it" : "Stop them"}
            </button>
          )}
        </p>
      )}
      {links.length > 0 && (
        <ul className="grid justify-items-start gap-1 px-4">
          {links.map((link) => (
            <li key={link.name}>
              <button
                type="button"
                className="link"
                onClick={() => go(link.to, null, { alone: true })}
              >
                {link.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Takes back everything the task did, after saying what that is and what it can't reach. */
function UndoAll({ task }: { task: Task }) {
  const { undo } = useTaskActions();
  const [asking, setAsking] = useState(false);
  const { conversations, drafts, waiting, made, sent, stays } = task.undo;
  const parts = [
    conversations && `${plural(conversations, "conversation")} back where they were`,
    waiting && `${plural(waiting, "email")} on the way stopped and thrown away`,
    drafts && `${plural(drafts, "draft")} thrown away`,
    made && `${plural(made, "thing")} it set up removed, such as a rule or a memory`,
  ].filter(Boolean);
  if (isActive(task.status) || task.status === "asking" || !parts.length) return null;
  if (!asking)
    return (
      <p className="px-4">
        <button type="button" className="link" onClick={() => setAsking(true)}>
          Undo everything it did
        </button>
      </p>
    );
  return (
    <div className="page mx-0 rounded-lg px-4 py-3.5 shadow-sheet">
      <p className="font-semibold">Undo everything this task did?</p>
      <ul className="mt-1.5 grid list-disc gap-0.5 pl-4 text-pretty">
        {parts.map((part) => (
          <li key={String(part)}>{part}</li>
        ))}
      </ul>
      {(sent > 0 || stays.length > 0) && (
        <p className="mt-2 text-pretty text-soft">
          Not possible any more:{" "}
          {[sent > 0 && `${plural(sent, "email")} that left`, ...stays].filter(Boolean).join(", ")}.
        </p>
      )}
      <div className="mt-3 flex gap-1">
        <button
          type="button"
          className="btn btn-go"
          disabled={undo.isPending}
          onClick={() => undo.mutate(task.id, { onSuccess: () => setAsking(false) })}
        >
          {undo.isPending ? "One moment" : "Undo it all"}
        </button>
        <button type="button" className="btn btn-text text-ink" onClick={() => setAsking(false)}>
          Leave it
        </button>
      </div>
    </div>
  );
}

const lastAnswer = (task: Task) => task.events.findLast((e) => e.kind === "agent")?.text ?? "";
/** Reads the answer out when it is ready, for people who asked by voice. */
function useSpokenAnswer(task: Task) {
  const { feature } = useFeature("voice");
  const before = useRef(task.status);
  useEffect(() => {
    const was = before.current;
    before.current = task.status;
    if (!feature?.on || was === task.status || !isActive(was) || isActive(task.status)) return;
    const { speak: when } = feature.settings;
    if (when === "never" || (when === "spoken" && !wasSpoken(task.id))) return;
    const question = task.events.findLast((e) => e.call?.state === "waiting")?.call;
    speak(
      task.status === "asking" ? `I need your answer. ${question?.label ?? ""}` : lastAnswer(task),
      feature.settings,
    );
  }, [task, feature]);
  useEffect(() => () => void stopSpeaking(), []);
}

function Failed({ task }: { task: Task }) {
  const { say } = useTaskActions();
  return (
    <div className="px-4" role="alert">
      <p className="font-medium text-pretty break-words text-ember">
        {task.error || "Something went wrong and it could not go on."}
      </p>
      <button
        type="button"
        className="btn btn-go mt-3"
        disabled={say.isPending}
        onClick={() => say.mutate({ id: task.id, text: "Try again" })}
      >
        Try again
      </button>
    </div>
  );
}

/** Where the person decides and adds things. It stays in one place, whatever is asked. */
export function Foot({
  task,
  question,
  waiting,
  secret,
  limits,
  keys,
  onSaid,
}: {
  task: Task;
  question?: Call;
  /** How many questions wait, this one included. */
  waiting: number;
  secret?: string;
  limits?: Limits;
  keys: boolean;
  onSaid?: () => void;
}) {
  const { say, answer } = useTaskActions();
  const asks = question?.tool === "ask_person";
  const permission = question && !asks;
  return (
    <div className="px-4 pt-2 pb-4 wide:px-6">
      {question && (
        <Decide
          key={question.id}
          call={question}
          taskId={task.id}
          secret={secret}
          limits={limits}
          keys={keys}
          place={waiting > 1 ? `The first of ${waiting} questions` : undefined}
        />
      )}
      {task.status === "planned" ? (
        <p className="px-4 pb-1 text-pretty text-soft">
          You don't have to keep this open. You find the result under Tasks.
        </p>
      ) : (
        <SayField
          label={asks ? "Your answer" : "Say something to the agent"}
          placeholder={
            asks
              ? "Or answer in your own words"
              : permission
                ? "Or say what should be different"
                : isActive(task.status)
                  ? "Add something, or correct it"
                  : "What next?"
          }
          send={asks ? "Answer" : permission ? "Ask for this instead" : "Tell it"}
          busy={say.isPending || answer.isPending}
          onSend={(text, files) => {
            const fileIds = files.map((file) => file.id);
            // An answer has room for 4000 letters and no files. Anything more is a new message.
            const given = question && !files.length && text.length <= 4000;
            if (given)
              answer.mutate({
                task: task.id,
                id: question.id,
                ...(asks ? { yes: true, note: text } : readAnswer(text)),
              });
            else say.mutate({ id: task.id, text, fileIds });
            onSaid?.();
          }}
        />
      )}
    </div>
  );
}
