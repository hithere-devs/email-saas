import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  dayName,
  lead,
  ownWords,
  peopleNames,
  plural,
  recently,
  shortTime,
  silence,
} from "@/lib/format";
import { listStops, placeInQueue, stopId } from "@/lib/queue";
import { type TodayCard, useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { type Patch, useThreadActions } from "@/lib/use-thread-actions";
import { NextEvent } from "../features/calendar/next";
import { PeopleLinks, PersonLink } from "../features/people/person-link";
import { TeamStrip } from "../features/team";
import { Act, Acts, Answer } from "./answer";
import { ConversationSkeleton, Messages, Wanted } from "./conversation";
import { type How, rowKey, Side, useDesk } from "./desk";
import { useToday } from "./header";
import { MailboxTag } from "./mailbox";
import { AsideButton, Notices } from "./notices";
import { WithRail } from "./rail";
import { Skim } from "./skim";
import { SnoozeMenu } from "./snooze-menu";
import { TodayNotes } from "./today-notes";

/** Kept while people look at something else and come back, for each mailbox and for all together. */
let startedAt: number | null = null;
const leftAt = new Map<string, string>();

/** Everything that needs a decision, one at a time, from the newest back to the oldest. */
export function Today() {
  const desk = useDesk();
  const view = desk.only?.id ?? "all";
  const act = useThreadActions();
  const { data, isPending, isError, refetch } = useToday();
  const [at, setAt] = useState<string | null>(leftAt.get(view) ?? null);
  const lastIndex = useRef(0);
  const wasClear = useRef(false);
  const lastCount = useRef(0);

  const fresh = (row: Parameters<typeof rowKey>[0]) =>
    !desk.handled.has(rowKey(row)) && !desk.leaving.has(row.id);
  const decisions = data?.decisions.filter(fresh) ?? [];
  const followUps = data?.followUps.filter(fresh) ?? [];
  const skim = data?.skim.filter(fresh) ?? [];
  const cards = [...decisions, ...followUps];
  const stops = listStops(
    cards.map((card) => card.id),
    skim.length > 0,
  );
  const index = placeInQueue(stops, at, lastIndex.current);
  const stop = stops[index] ?? { kind: "end" as const };
  const here = stopId(stop);
  const isClear = Boolean(data) && stop.kind === "end" && !cards.length;

  useEffect(() => {
    lastIndex.current = index;
    if (!data) return;
    leftAt.set(view, here);
    setAt(here);
  }, [index, here, data, view]);
  // New mail, or mail that was brought back, comes straight in after everything was cleared.
  useEffect(() => {
    if (stops.length > 1) startedAt ??= Date.now();
    if (wasClear.current && stops.length > lastCount.current) setAt(null);
    wasClear.current = isClear;
    lastCount.current = stops.length;
  });
  const { setClear, resumed } = desk;
  useEffect(() => {
    setClear(isClear);
    return () => setClear(false);
  }, [isClear, setClear]);
  useEffect(() => {
    if (resumed) setAt(resumed.threadId);
  }, [resumed]);

  const { open, view: side } = desk;
  const aside = data?.shelf.length ?? 0;
  useKeys({ a: aside > 0 && side.kind === "context" && (() => open({ kind: "aside" })) });

  const move = (by: 1 | -1) => {
    const next = stops[index + by];
    if (next) setAt(stopId(next));
  };
  const finish = (card: TodayCard, patch: Patch, how: How, message: string) => {
    desk.handle(card, how);
    act([card.id], { ...patch, unread: false }, message, () => {
      desk.unhandle(card.id);
      setAt(card.id);
    });
  };

  if (isPending) return <ConversationSkeleton />;
  // What was loaded stays on the screen when a later look fails.
  if (isError && !data)
    return (
      <div className="column grid justify-items-start gap-4 pt-16">
        <h1 className="flare text-3xl">Today did not load</h1>
        <p className="text-lg text-soft">The server may be restarting. Your mail is safe.</p>
        <button type="button" className="btn btn-go" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  if (isClear)
    return <Clear preparing={data.preparing} unread={skim.length} onSkim={() => setAt("skim")} />;

  const card = stop.kind === "card" ? cards.find((c) => c.id === stop.id) : undefined;
  const progress = (
    <Progress
      done={
        [...desk.handled.values()].filter((how) => how === "answered" || how === "nudged").length
      }
      cards={cards.length}
      at={index}
      text={[
        decisions.length && plural(decisions.length, "decision"),
        followUps.length && plural(followUps.length, "follow-up"),
        skim.length && `${skim.length} to skim`,
      ]
        .filter(Boolean)
        .join(", ")}
      preparing={data.preparing}
    />
  );
  const later = cards.filter((c) => c.id !== card?.id && cards.indexOf(c) > index).slice(0, 3);
  const top = (
    <>
      <NextEvent />
      <TodayNotes />
      <Notices />
      {progress}
    </>
  );
  return (
    <WithRail
      label="Everything for today"
      items={cards}
      current={here}
      onOpen={setAt}
      skim={skim.length}
      onSkim={() => setAt("skim")}
    >
      {stop.kind === "skim" ? (
        <Skim rows={skim} progress={top} onBack={() => move(-1)} onLeave={() => move(1)} />
      ) : card ? (
        <Card
          key={card.id}
          card={card}
          nudge={followUps.includes(card)}
          progress={top}
          later={later}
          skimCount={skim.length}
          onGo={setAt}
          onMove={move}
          onFinish={finish}
        />
      ) : (
        <Skipped
          cards={cards}
          onOpen={setAt}
          onBack={() => setAt(stopId(stops[0] ?? { kind: "end" }))}
        />
      )}
    </WithRail>
  );
}

function Card({
  card,
  nudge,
  progress,
  later,
  skimCount,
  onGo,
  onMove,
  onFinish,
}: {
  card: TodayCard;
  nudge: boolean;
  progress: React.ReactNode;
  later: TodayCard[];
  skimCount: number;
  onGo: (id: string) => void;
  onMove: (by: 1 | -1) => void;
  onFinish: (card: TodayCard, patch: Patch, how: How, message: string) => void;
}) {
  const { view } = useDesk();
  const active = view.kind === "context";
  const [all, setAll] = useState(false);
  const [snoozing, setSnoozing] = useState(false);
  const done = () => onFinish(card, { status: "done" }, "done", "Marked done");
  const { latest } = card;

  // Fetched ahead, so the next email is there at once.
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const nextId = later[0]?.id;
  useEffect(() => {
    if (nextId) queryClient.prefetchQuery(trpc.thread.queryOptions({ id: nextId }));
  }, [nextId, queryClient, trpc]);

  // Reading on is possible next to an open task. Acting on mail needs its own controls in view.
  useKeys(
    active || view.kind === "task"
      ? {
          j: () => onMove(1),
          ArrowDown: () => onMove(1),
          ArrowRight: () => onMove(1),
          k: () => onMove(-1),
          ArrowUp: () => onMove(-1),
          ArrowLeft: () => onMove(-1),
        }
      : {},
    1,
  );
  useKeys(
    active
      ? {
          e: done,
          h: () => setSnoozing(true),
          o: () => setAll((is) => !is),
          "#": () => onFinish(card, { status: "trash" }, "done", "Moved to trash"),
        }
      : {},
    1,
  );

  return (
    <div className="h-full overflow-y-auto">
      <article className="column arrive pt-2 pb-14 wide:pt-5">
        {progress}
        <Wanted
          who={
            nudge ? (
              <PeopleLinks people={card.people} />
            ) : latest.outgoing ? (
              "You"
            ) : (
              <PersonLink person={latest.from} />
            )
          }
          tag={<MailboxTag id={card.mailboxId} className="mr-2.5" />}
          day={dayName(latest.sentAt)}
          subject={card.subject}
          ask={card.ask}
          dueAt={card.dueAt}
          note={
            nudge
              ? `No answer ${silence(latest.sentAt)}${card.seenAt ? `, but opened ${recently(card.seenAt)}` : ""}`
              : undefined
          }
          summary={card.summary}
        />
        <TeamStrip threadId={card.id} mailboxId={card.mailboxId} />
        <div className="mt-7">
          <Original card={card} all={all} />
          {card.messageCount > 1 && (
            <button
              type="button"
              className="link mt-5 inline-flex items-center gap-2"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show only the latest message" : `Open all ${card.messageCount} messages`}
              <span aria-hidden="true" className="key text-soft max-wide:hidden">
                O
              </span>
            </button>
          )}
        </div>
        {(later.length > 0 || skimCount > 0) && (
          <section className="mt-12 vast:hidden" aria-label="After this">
            <h2 className="text-sm text-soft">After this</h2>
            <ul className="mt-1">
              {later.map((next) => (
                <li key={next.id}>
                  <button
                    type="button"
                    className="-mx-2 flex w-[calc(100%+1rem)] items-baseline gap-3 rounded-md px-2 py-1.5 text-left hover:bg-hover"
                    onClick={() => onGo(next.id)}
                  >
                    <span className="min-w-0 truncate font-medium">{lead(next)}</span>
                    <span className="ml-auto shrink-0 text-sm text-soft">
                      <MailboxTag id={next.mailboxId} className="mr-2" />
                      {peopleNames(next.people)}, {shortTime(next.lastMessageAt)}
                    </span>
                  </button>
                </li>
              ))}
              {later.length < 3 && skimCount > 0 && (
                <li>
                  <button
                    type="button"
                    className="-mx-2 flex w-[calc(100%+1rem)] rounded-md px-2 py-1.5 text-left font-medium hover:bg-hover"
                    onClick={() => onGo("skim")}
                  >
                    Skim {plural(skimCount, "message")} nobody needs you for
                  </button>
                </li>
              )}
            </ul>
          </section>
        )}
      </article>

      <Side>
        <div className="flex min-h-0 flex-col max-wide:max-h-[72dvh] wide:flex-1">
          <Answer
            key={card.id}
            thread={card}
            choices={card.choices}
            to={card.replyTo.to}
            cc={card.replyTo.cc}
            numbers
            onAnswered={() => {}}
          />
          <Acts>
            <Act name="Done" keys="E" onClick={done} />
            <SnoozeMenu
              open={snoozing}
              onOpenChange={setSnoozing}
              onPick={(until) => onFinish(card, { snoozedUntil: until }, "snoozed", "Snoozed")}
            >
              <Act name="Snooze" keys="H" />
            </SnoozeMenu>
            <Act name="Skip" keys="J" onClick={() => onMove(1)} />
            <AsideButton />
          </Acts>
        </div>
      </Side>
    </div>
  );
}

/** The email as it was sent, always in view. Earlier messages are one line each until opened. */
function Original({ card, all }: { card: TodayCard; all: boolean }) {
  const trpc = useTRPC();
  const { data, isError } = useQuery(trpc.thread.queryOptions({ id: card.id }));
  if (data) return <Messages key={String(all)} messages={data.messages} all={all} />;
  if (!isError) return <div className="wait mt-5 h-24" role="status" aria-label="Loading" />;
  return (
    <section className="border-t pt-5">
      <p className="text-soft">The original did not load, so this is its text.</p>
      <div className="letter mt-2.5 whitespace-pre-wrap">
        {ownWords(card.latest.text).map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the text of one message never changes order
          <p key={index}>{line}</p>
        ))}
      </div>
    </section>
  );
}

function Progress({
  done,
  cards,
  at,
  text,
  preparing,
}: {
  done: number;
  cards: number;
  at: number;
  text: string;
  preparing: number;
}) {
  const ticks = [
    ...Array.from({ length: Math.min(done, 12) }, (_, i) => ({ id: `done${i}`, look: "bg-field" })),
    ...Array.from({ length: Math.min(cards, 24) }, (_, i) => ({
      id: `left${i}`,
      look: i === at ? "bg-ink" : "bg-line",
    })),
  ];
  return (
    <div className="mb-6 flex min-h-5 wide:mb-9 flex-wrap items-center gap-x-4 gap-y-2 text-sm text-soft">
      <span className="flex gap-[3px]" aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick.id} className={`h-1.5 w-5 rounded-[1px] ${tick.look}`} />
        ))}
      </span>
      <span>{text}</span>
      {preparing > 0 && (
        <span className="ml-auto">Autopilot is reading {plural(preparing, "message")}</span>
      )}
    </div>
  );
}

function Skipped({
  cards,
  onOpen,
  onBack,
}: {
  cards: TodayCard[];
  onOpen: (id: string) => void;
  onBack: () => void;
}) {
  useKeys({ Enter: onBack, k: onBack, ArrowUp: onBack, ArrowLeft: onBack }, 1);
  return (
    <div className="h-full overflow-y-auto">
      <div className="column arrive pt-5 pb-14">
        <Notices />
        <h1 className="flare mt-10 text-3xl">
          {plural(cards.length, "thing")} still {cards.length === 1 ? "needs" : "need"} you
        </h1>
        <ul className="mt-6 border-t">
          {cards.map((card) => (
            <li key={card.id} className="border-b">
              <button
                type="button"
                className="-mx-2 flex w-[calc(100%+1rem)] items-baseline gap-3 rounded-md px-2 py-3 text-left hover:bg-hover"
                onClick={() => onOpen(card.id)}
              >
                <span className="min-w-0 truncate text-lg font-semibold">{lead(card)}</span>
                <span className="ml-auto shrink-0 text-soft">
                  <MailboxTag id={card.mailboxId} className="mr-2" />
                  {peopleNames(card.people)}, {shortTime(card.lastMessageAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <Side>
        <div className="px-4 py-3 wide:flex-1 wide:px-10 wide:pt-16">
          <button type="button" className="btn btn-go h-11 px-5 text-lg" onClick={onBack}>
            Go through them again{" "}
            <span aria-hidden="true" className="key opacity-80 max-wide:hidden">
              Enter
            </span>
          </button>
        </div>
        <Acts>
          <AsideButton />
        </Acts>
      </Side>
    </div>
  );
}

/** Nothing is left. The whole window becomes your side. */
function Clear({
  preparing,
  unread,
  onSkim,
}: {
  preparing: number;
  /** Mail that was left alone in the skim step. */
  unread: number;
  onSkim: () => void;
}) {
  const { handled, boxes, only, receiveSample } = useDesk();
  const inView = only ? [only] : boxes;
  const count = (how: How) => [...handled.values()].filter((h) => h === how).length;
  const parts = [
    count("answered") && `${count("answered")} answered`,
    count("nudged") && `${count("nudged")} nudged`,
    count("snoozed") && `${count("snoozed")} snoozed`,
    count("done") && `${count("done")} done`,
  ].filter(Boolean);
  const minutes = startedAt ? Math.max(1, Math.round((Date.now() - startedAt) / 60_000)) : 0;
  return (
    <div className="field sweep fixed inset-0 z-10 flex flex-col justify-center px-5 pb-24 wide:px-[7vw]">
      <h1 className="flare text-[clamp(3.25rem,6.6vw,7rem)] leading-[0.94] tracking-[-0.03em]">
        {preparing > 0 ? "Nothing needs you so far" : "Nothing needs you"}
      </h1>
      <p className="mt-6 max-w-[34rem] text-xl text-soft">
        {parts.length
          ? `${parts.join(", ")}${minutes ? `, in ${plural(minutes, "minute")}` : ""}. New mail that wants something from you will show up here.`
          : "New mail that wants something from you will show up here."}
      </p>
      {preparing > 0 && (
        <p className="mt-3 text-soft">Autopilot is reading {plural(preparing, "message")} now.</p>
      )}
      <div className="mt-8 flex flex-wrap gap-2">
        {inView.some((box) => box.provider === "sample") && (
          <button type="button" className="btn btn-go h-11 px-5" onClick={receiveSample}>
            Receive a sample email
          </button>
        )}
        {unread > 0 && (
          <button type="button" className="btn btn-line h-11 px-5" onClick={onSkim}>
            Skim the {plural(unread, "message")} you left
          </button>
        )}
      </div>
      <div className="mt-10 max-w-[46rem]">
        <TodayNotes />
        <Notices />
      </div>
      <Side>
        <div className="mt-auto">
          <Acts>
            <AsideButton />
          </Acts>
        </div>
      </Side>
    </div>
  );
}
