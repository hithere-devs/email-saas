import { useCallback, useEffect, useRef, useState } from "react";
import { splitCitations } from "@/lib/citations";
import { plural, shortTime } from "@/lib/format";
import { findGap } from "@/lib/gaps";
import { readStream } from "@/lib/read-stream";
import type { Lane, Person } from "@/lib/trpc";
import { useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { type Item, ProposalCard, useApprove } from "./proposal";

export type Source = {
  number: number;
  threadId: string;
  mailboxId: string;
  subject: string;
  from: Person;
  sentAt: string;
  excerpt: string;
};
export type Proposal =
  | {
      id: string;
      kind: "change";
      label: string;
      reason: string;
      threads: { id: string; mailboxId: string; subject: string; from: string }[];
      patch: { status?: "done" | "trash"; lane?: Lane; starred?: boolean; snoozedUntil?: string };
    }
  | {
      id: string;
      kind: "reply";
      threadId: string;
      mailboxId: string;
      subject: string;
      to: Person[];
      cc: Person[];
      text: string;
    }
  | {
      id: string;
      kind: "message";
      mailboxId: string;
      to: Person[];
      subject: string;
      text: string;
      known: boolean;
    }
  | { id: string; kind: "rule"; text: string };

type StreamEvent =
  | { type: "step"; text: string }
  | { type: "sources"; sources: Source[] }
  | { type: "text"; text: string }
  | { type: "proposal"; proposal: Proposal }
  | { type: "error"; message: string };

export type Turn = {
  id: string;
  question: string;
  answer: string;
  steps: string[];
  sources: Source[];
  items: Item[];
  problem: string | null;
  busy: boolean;
};

/** What the model should know about an earlier answer, including what became of its suggestions. */
export function recall(turn: Pick<Turn, "answer" | "items">) {
  const lines = turn.items.map(({ proposal, state }) => {
    const what =
      proposal.kind === "change"
        ? `${proposal.label}, ${plural(proposal.threads.length, "conversation")} (${proposal.threads.map((t) => t.subject).join("; ")})`
        : proposal.kind === "rule"
          ? `rule "${proposal.text}"`
          : `${proposal.kind === "reply" ? `reply in "${proposal.subject}"` : `message "${proposal.subject}"`} to ${proposal.to.map((p) => p.address).join(", ")}: "${proposal.text}"`;
    const fate =
      state === "done" ? "Approved" : state === "removed" ? "Turned down" : "Not approved yet";
    return `Proposed: ${what}. ${fate}.`;
  });
  return [turn.answer.trim(), ...lines].filter(Boolean).join("\n").slice(0, 7900);
}

/** One conversation with the assistant. It survives closing the panel. */
export function useAssistant() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const abort = useRef<AbortController | null>(null);
  const latest = useRef(turns);
  latest.current = turns;
  useEffect(() => () => abort.current?.abort(), []);

  const change = useCallback(
    (id: string, edit: (turn: Turn) => Partial<Turn>) =>
      setTurns((all) => all.map((turn) => (turn.id === id ? { ...turn, ...edit(turn) } : turn))),
    [],
  );
  const changeItem = useCallback(
    (turnId: string, itemId: string, patch: Partial<Item>) =>
      change(turnId, (turn) => ({
        items: turn.items.map((item) =>
          item.proposal.id === itemId ? { ...item, ...patch } : item,
        ),
      })),
    [change],
  );

  const ask = useCallback(
    async (question: string, mailboxId?: string) => {
      abort.current?.abort();
      const stop = new AbortController();
      abort.current = stop;
      const id = crypto.randomUUID();
      const messages = [
        ...latest.current
          .map((turn) => ({ question: turn.question, answer: recall(turn) }))
          .filter((turn) => turn.answer)
          .slice(-8)
          .flatMap((turn) => [
            { role: "user", text: turn.question },
            { role: "assistant", text: turn.answer },
          ]),
        { role: "user", text: question },
      ];
      setTurns((all) => [
        ...all.map((turn) => (turn.busy ? { ...turn, busy: false } : turn)),
        { id, question, answer: "", steps: [], sources: [], items: [], problem: null, busy: true },
      ]);
      try {
        await readStream<StreamEvent>(
          "/api/assistant",
          { messages, mailboxId },
          (event) => {
            if (event.type === "error") throw new Error(event.message);
            change(id, (turn) => {
              if (event.type === "text") return { answer: turn.answer + event.text };
              if (event.type === "step") return { steps: [...turn.steps, event.text] };
              if (event.type === "sources") return { sources: [...turn.sources, ...event.sources] };
              return { items: [...turn.items, { proposal: event.proposal, state: "open" }] };
            });
          },
          stop.signal,
        );
        change(id, (turn) => ({
          busy: false,
          problem:
            turn.answer.trim() || turn.items.length
              ? null
              : "The AI model sent back nothing. Try asking in another way.",
        }));
      } catch (error) {
        change(id, () => ({
          busy: false,
          problem: stop.signal.aborted ? null : (error as Error).message,
        }));
      }
    },
    [change],
  );
  const stop = useCallback(() => abort.current?.abort(), []);
  const reset = useCallback(() => {
    abort.current?.abort();
    setTurns([]);
  }, []);
  return { turns, ask, stop, reset, changeItem };
}

const starters = [
  "Clear the newsletters",
  "What do I have to do this week?",
  "Who hasn't answered me yet?",
];

export function Assistant({
  talk,
  onOpenThread,
}: {
  talk: ReturnType<typeof useAssistant>;
  onOpenThread: (id: string) => void;
}) {
  const { close, only, boxes } = useDesk();
  const { turns, stop, reset, changeItem } = talk;
  // Questions follow the switcher: one mailbox, or all of them.
  const ask = (question: string) => talk.ask(question, only?.id);
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const newest = useRef<HTMLElement>(null);
  const approve = useApprove(changeItem);
  const last = turns.at(-1);
  const busy = Boolean(last?.busy);

  useEffect(() => {
    input.current?.focus();
  }, []);
  // A new question goes to the top and stays there, so nothing jumps while the answer grows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a question is asked
  useEffect(() => {
    newest.current?.scrollIntoView({ block: "start" });
  }, [last?.id]);

  const open = turns.flatMap((turn) =>
    turn.items.filter((item) => item.state === "open").map((item) => ({ turn, item })),
  );
  const ready = open.filter(({ item }) => canApproveWithOthers(item));
  const alone = open.length - ready.length;
  const submit = () => {
    const wanted = text.trim();
    if (!wanted || busy) return;
    setText("");
    ask(wanted);
  };

  return (
    <section aria-label="Assistant" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-8 py-2 wide:px-10 wide:pt-3">
        <h2 className="flare text-2xl">Assistant</h2>
        <span className="-mr-2 ml-auto flex">
          {turns.length > 0 && (
            <button type="button" className="btn btn-text px-2" onClick={reset}>
              Start over
            </button>
          )}
          <button type="button" className="btn btn-text px-2" onClick={close}>
            Close{" "}
            <span aria-hidden="true" className="key max-wide:hidden">
              Esc
            </span>
          </button>
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 wide:px-6">
        {turns.length === 0 && (
          <div className="px-4 pt-1">
            <p className="text-soft">
              Ask about your mail, or say what you want done. Nothing happens until you approve it.
              {boxes.length > 1 &&
                (only
                  ? ` It looks only in ${only.label}.`
                  : " It looks in all your mailboxes. Switch to one to keep it there.")}
            </p>
            <ul className="mt-3 -ml-3 grid justify-items-start">
              {starters.map((starter) => (
                <li key={starter}>
                  <button
                    type="button"
                    className="btn btn-text px-3 font-semibold text-ink"
                    onClick={() => ask(starter)}
                  >
                    {starter}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {turns.map((turn) => (
          <article
            key={turn.id}
            ref={turn === last ? newest : undefined}
            className="pt-3 pb-5 last:min-h-full"
          >
            <h3 className="px-4 text-lg font-semibold text-pretty">{turn.question}</h3>
            <Steps turn={turn} />
            {turn.answer.trim() && (
              <p
                className="mt-2 px-4 text-lg leading-normal text-pretty whitespace-pre-wrap"
                aria-live="polite"
                aria-busy={turn.busy}
              >
                <Cited turn={turn} onOpenThread={onOpenThread} />
              </p>
            )}
            {turn.problem && (
              <p role="alert" className="mt-2 px-4 font-medium text-ember">
                {turn.problem}{" "}
                <button type="button" className="link" onClick={() => ask(turn.question)}>
                  Ask again
                </button>
              </p>
            )}
            <Sources sources={turn.sources} onOpenThread={onOpenThread} />
            {turn.items.length > 0 && (
              <ul className="mt-4 grid gap-2.5">
                {turn.items.map((item) => (
                  <li key={item.proposal.id}>
                    <ProposalCard
                      item={item}
                      onChange={(patch) => changeItem(turn.id, item.proposal.id, patch)}
                      onApprove={() => approve(turn.id, item)}
                      onOpenThread={onOpenThread}
                    />
                  </li>
                ))}
              </ul>
            )}
          </article>
        ))}
      </div>

      <div className="grid gap-3 px-4 pt-3 pb-4 wide:px-6">
        {ready.length > 1 && !busy && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <button
              type="button"
              className="btn btn-go px-4"
              onClick={async () => {
                for (const { turn, item } of ready) await approve(turn.id, item);
              }}
            >
              Approve all {ready.length}
            </button>
            {alone > 0 && (
              <span className="text-sm text-soft">
                {plural(alone, "other needs", "others need")} a closer look first
              </span>
            )}
          </div>
        )}
        <form
          className="flex items-end gap-2 rounded-lg border border-soft py-1 pr-1 pl-4 focus-within:outline-2 focus-within:outline-ink"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <textarea
            ref={input}
            rows={1}
            aria-label="Ask or tell the assistant"
            className="field-sizing-content max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-lg outline-none"
            placeholder={turns.length ? "Add something, or change it" : "Ask or tell"}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              } else if (event.key === "Escape") {
                event.stopPropagation();
                close();
              }
            }}
          />
          {busy ? (
            <button type="button" className="btn btn-line" onClick={stop}>
              Stop
            </button>
          ) : (
            <button type="submit" className="btn btn-go" disabled={!text.trim()}>
              Ask
            </button>
          )}
        </form>
      </div>
    </section>
  );
}

/** Strangers' addresses, gaps and unread rules each need a look of their own. */
function canApproveWithOthers({ proposal, preview }: Item) {
  if (proposal.kind === "change") return proposal.threads.length > 0;
  if (proposal.kind === "rule") return Boolean(preview);
  return !findGap(proposal.text) && (proposal.kind === "reply" || proposal.known);
}

/** What it is doing, with the time it has taken, because a local model can need a minute. */
function Steps({ turn }: { turn: Turn }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!turn.busy) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [turn.busy]);
  const steps = [...new Set(turn.steps)];
  if (!turn.busy && !steps.length) return null;
  if (!turn.busy) return <p className="mt-1 px-4 text-sm text-soft">{steps.join(". ")}</p>;
  const now = turn.items.length
    ? "Working on the rest"
    : turn.answer
      ? "Writing"
      : "Reading your mail";
  return (
    <ol className="mt-1.5 grid gap-1 px-4 text-soft" aria-live="polite">
      {steps.map((step) => (
        <li key={step} className="truncate">
          {step}
        </li>
      ))}
      <li className="flex items-baseline gap-2 font-medium text-ink">
        <span className="wait size-2 self-center rounded-[1px] bg-go" aria-hidden="true" />
        {now}
        {seconds > 4 && (
          <span className="text-sm font-normal text-soft">
            {seconds} seconds{seconds > 14 && !steps.length && ". This can take a minute."}
          </span>
        )}
      </li>
    </ol>
  );
}

function Cited({ turn, onOpenThread }: { turn: Turn; onOpenThread: (id: string) => void }) {
  return splitCitations(turn.answer.trim()).map((part) => {
    if ("text" in part) return <span key={part.at}>{part.text}</span>;
    // Shown in the order they are listed below. The model's own numbers can start anywhere.
    return part.numbers.map((number) => {
      const place = turn.sources.findIndex((s) => s.number === number);
      const source = turn.sources[place];
      return (
        source && (
          <button
            key={`${part.at} ${number}`}
            type="button"
            className="mx-px rounded-sm px-1 align-[0.15em] text-xs font-bold underline underline-offset-2 hover:bg-hover"
            title={source.subject}
            aria-label={`Open ${source.subject}`}
            onClick={() => onOpenThread(source.threadId)}
          >
            {place + 1}
          </button>
        )
      );
    });
  });
}

function Sources({
  sources,
  onOpenThread,
}: {
  sources: Source[];
  onOpenThread: (id: string) => void;
}) {
  if (!sources.length) return null;
  return (
    <ul className="mt-2 px-1" aria-label="Where this came from">
      {sources.map((source, index) => (
        <li key={source.number}>
          <button
            type="button"
            className="flex w-full items-baseline gap-2.5 rounded-md px-3 py-1 text-left hover:bg-hover"
            title={source.excerpt}
            onClick={() => onOpenThread(source.threadId)}
          >
            <span className="w-3 shrink-0 text-xs font-bold">{index + 1}</span>
            <span className="min-w-0 truncate">
              {source.subject}
              <span className="ml-2 text-soft">{source.from.name || source.from.address}</span>
              <MailboxTag id={source.mailboxId} className="ml-2" />
            </span>
            <span className="ml-auto shrink-0 text-sm text-soft">
              {shortTime(new Date(source.sentAt))}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
