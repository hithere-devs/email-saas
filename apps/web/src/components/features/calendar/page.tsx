import { CaretLeft, CaretRight, Plus } from "@phosphor-icons/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { addDays, addMonths, isToday, startOfDay, startOfMonth } from "date-fns";
import { useEffect, useMemo, useRef, useState } from "react";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { Act, Acts } from "../../mail/answer";
import { Side, useDesk } from "../../mail/desk";
import { AnswerButtons, EventLine } from "./bits";
import "./calendar.css";
import { AddCalendar } from "./connect";
import { Details } from "./details";
import { EventForm, type NewEvent } from "./form";
import { DayStrip, Hours, Month } from "./grid";
import { useCalendarActions, useCalendarSettings, useCalendars, useSources } from "./hooks";
import {
  clockTime,
  dayKey,
  daysShown,
  dayTitle,
  type EventDetails,
  fullDay,
  type Happening,
  monthDays,
  onDay,
  periodTitle,
  splitKey,
  stepFrom,
  type ViewName,
} from "./lib";

/** Where the calendar was left, so looking at a mail and coming back changes nothing. */
let leftAt: { date: Date; view: ViewName | null } = { date: new Date(), view: null };

/** Follows the width of the window, because a week has no room on a phone. */
function useNarrow() {
  const query = "(width < 56rem)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const change = () => setNarrow(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return narrow;
}

export function CalendarPage({ part }: { part: string | null }) {
  const trpc = useTRPC();
  const { view: side } = useDesk();
  const settings = useCalendarSettings();
  const narrow = useNarrow();
  const [date, setDate] = useState(leftAt.date);
  const [chosen, setChosen] = useState<ViewName | null>(leftAt.view);
  const [writing, setWriting] = useState<{ event?: EventDetails; start?: NewEvent } | null>(null);
  const wanted = chosen ?? settings?.view ?? "week";
  const view: ViewName = narrow && wanted === "week" ? "day" : wanted;
  const weekStart = settings?.weekStart ?? 1;
  useEffect(() => {
    leftAt = { date, view: chosen };
  }, [date, chosen]);

  const days = useMemo(() => daysShown(view, date, weekStart), [view, date, weekStart]);
  const week = useMemo(() => daysShown("week", date, weekStart), [date, weekStart]);
  const month = useMemo(() => monthDays(date, weekStart), [date, weekStart]);
  // One question covers the small month as well, so moving between days asks nothing new.
  const range = useMemo(() => {
    const first = [days[0], month[0], week[0]].flatMap((d) => d ?? []);
    const last = [days.at(-1), month.at(-1), week.at(-1)].flatMap((d) => d ?? []);
    return {
      from: startOfDay(new Date(Math.min(...first.map(Number)))),
      to: addDays(startOfDay(new Date(Math.max(...last.map(Number)))), 1),
    };
  }, [days, month, week]);
  const {
    data: events = [],
    isError,
    refetch,
  } = useQuery(
    trpc.calendar.events.queryOptions(range, {
      refetchInterval: 30_000,
      placeholderData: keepPreviousData,
    }),
  );
  const { colorOf, any } = useCalendars();
  const current = part ? splitKey(part) : null;

  // A link to an event also shows its day.
  const followed = useRef<string | null>(null);
  const { data: linked } = useQuery(
    trpc.calendar.event.queryOptions(current ?? { id: "" }, { enabled: Boolean(current) }),
  );
  useEffect(() => {
    if (!part || !linked || followed.current === part) return;
    followed.current = part;
    if (!days.some((day) => dayKey(day) === dayKey(linked.start))) setDate(linked.start);
  }, [part, linked, days]);

  const open = (event: Happening | null) => {
    setWriting(null);
    if (event) followed.current = event.key;
    go("calendar", event?.key ?? null, { replace: Boolean(part) });
  };
  const write = (start?: NewEvent) => {
    if (part) go("calendar", null, { replace: true });
    setWriting({ start });
  };
  const plan = (start: Date) =>
    write({ start, end: new Date(start.getTime() + (settings?.length ?? 30) * 60_000) });
  const newOne = () => {
    if (days.some((day) => isToday(day))) return write();
    const at = startOfDay(days[0] ?? date);
    at.setHours(10);
    plan(at);
  };
  const step = (by: 1 | -1) => setDate((now) => stepFrom(view, now, by));
  const show = (next: ViewName) => setChosen(next);
  useKeys(
    side.kind === "context"
      ? {
          ...(!writing && {
            j: () => step(1),
            ArrowRight: () => step(1),
            k: () => step(-1),
            ArrowLeft: () => step(-1),
            t: () => setDate(new Date()),
            1: () => show("day"),
            2: () => show("week"),
            3: () => show("list"),
            n: newOne,
          }),
          Escape: writing
            ? () => setWriting(null)
            : Boolean(part) && (() => go("calendar", null, { replace: true })),
        }
      : {},
    1,
  );
  // A swipe goes to the next day, the way every calendar on a phone does.
  const touch = useRef<{ x: number; y: number } | null>(null);

  if (any === false) return <NoCalendar />;
  const views = [
    ["day", "Day"],
    ["week", "Week"],
    ["list", "List"],
  ] as const;
  const busySide = Boolean(writing || current);
  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onTouchStart={(event) => {
        const finger = event.touches[0];
        touch.current = finger ? { x: finger.clientX, y: finger.clientY } : null;
      }}
      onTouchEnd={(event) => {
        const finger = event.changedTouches[0];
        const from = touch.current;
        touch.current = null;
        if (!finger || !from || view === "list") return;
        const across = finger.clientX - from.x;
        if (Math.abs(across) > 70 && Math.abs(finger.clientY - from.y) < 45)
          step(across < 0 ? 1 : -1);
      }}
    >
      <header className="flex shrink-0 items-center gap-1 px-4 pt-3 pb-2 wide:px-6 wide:pt-4">
        <h1 className="flare min-w-0 flex-1 truncate text-2xl">{periodTitle(view, days)}</h1>
        <button
          type="button"
          className="btn btn-text px-2.5"
          onClick={() => setDate(new Date())}
          disabled={days.some((day) => isToday(day)) && view !== "list"}
        >
          <span aria-hidden="true" className="key max-wide:hidden">
            T
          </span>
          Today
        </button>
        <button
          type="button"
          className="btn-icon"
          aria-label="Earlier"
          title="Earlier (K)"
          onClick={() => step(-1)}
        >
          <CaretLeft size={16} />
        </button>
        <button
          type="button"
          className="btn-icon"
          aria-label="Later"
          title="Later (J)"
          onClick={() => step(1)}
        >
          <CaretRight size={16} />
        </button>
        <fieldset className="ml-2 flex rounded-md border border-soft/40 max-wide:hidden">
          <legend className="sr-only">Show</legend>
          {views.map(([id, name], index) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              title={`${name} (${index + 1})`}
              className={clsx(
                "h-8 px-3 first:rounded-l-[5px] last:rounded-r-[5px]",
                view === id ? "bg-go font-semibold text-on-go" : "hover:bg-hover",
              )}
              onClick={() => show(id)}
            >
              {name}
            </button>
          ))}
        </fieldset>
      </header>
      {isError && (
        <p className="px-4 pb-2 wide:px-6" role="alert">
          The calendar did not load.{" "}
          <button type="button" className="link" onClick={() => refetch()}>
            Try again
          </button>
        </p>
      )}
      <Troubles />
      {narrow && view === "day" && (
        <DayStrip days={week} selected={date} events={events} onPick={setDate} />
      )}
      {narrow && view === "day" && <WaitingLine onOpen={() => show("list")} />}
      {view === "list" ? (
        <List
          days={days}
          events={events}
          colorOf={colorOf}
          current={part}
          onOpen={open}
          onMore={() => step(1)}
          waiting={narrow}
        />
      ) : (
        <Hours
          key={view}
          days={days}
          events={events}
          colorOf={colorOf}
          current={part}
          onOpen={open}
          onNew={plan}
          onDay={(day) => {
            setDate(day);
            show("day");
          }}
        />
      )}
      <Side>
        <div
          className={clsx(
            "flex min-h-0 flex-1 flex-col",
            // On a phone, one event takes the whole screen. The calendar is one tap back.
            busySide &&
              "max-wide:field max-wide:fixed max-wide:inset-0 max-wide:z-30 max-wide:pt-[env(safe-area-inset-top)] max-wide:pb-[env(safe-area-inset-bottom)]",
          )}
        >
          {writing ? (
            <EventForm
              key={writing.event?.id ?? "new"}
              {...writing}
              onClose={() => setWriting(null)}
              onSaved={(id) => {
                setWriting(null);
                const same = writing.event?.original && writing.event.id === id;
                if (writing.start) go("calendar", null, { replace: true });
                else if (!same) go("calendar", null, { replace: true });
              }}
            />
          ) : current ? (
            <Details
              {...current}
              onClose={() => go("calendar", null, { replace: true })}
              onEdit={(event) => setWriting({ event })}
            />
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-6 pb-6 max-wide:hidden">
                <Waiting />
                <Month
                  days={month}
                  month={date}
                  shown={days}
                  events={events}
                  onPick={(day) => setDate(day)}
                />
                <div className="mt-1 flex justify-between">
                  <button
                    type="button"
                    className="btn btn-text px-2"
                    onClick={() => setDate(startOfMonth(addMonths(date, -1)))}
                  >
                    Month before
                  </button>
                  <button
                    type="button"
                    className="btn btn-text px-2"
                    onClick={() => setDate(startOfMonth(addMonths(date, 1)))}
                  >
                    Month after
                  </button>
                </div>
              </div>
              <Acts>
                <button type="button" className="btn btn-go" onClick={newOne}>
                  <Plus size={14} weight="bold" aria-hidden="true" />
                  New event
                  <span aria-hidden="true" className="key opacity-80 max-wide:hidden">
                    N
                  </span>
                </button>
                <span className="flex wide:hidden">
                  {views
                    .filter(([id]) => id !== "week")
                    .map(([id, name]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={view === id}
                        className={clsx(
                          "btn btn-text px-3",
                          view === id && "bg-hover font-semibold! text-ink!",
                        )}
                        onClick={() => show(id)}
                      >
                        {name}
                      </button>
                    ))}
                </span>
                <span className="ml-auto">
                  <Act name="Settings" onClick={() => go("settings", "calendar")} />
                </span>
              </Acts>
            </>
          )}
        </div>
      </Side>
    </div>
  );
}

/** What is planned, day by day. Days without anything are left out. */
function List({
  days,
  events,
  colorOf,
  current,
  onOpen,
  onMore,
  waiting,
}: {
  days: Date[];
  events: Happening[];
  colorOf: (id: string) => string;
  current: string | null;
  onOpen: (event: Happening) => void;
  onMore: () => void;
  waiting: boolean;
}) {
  const full = days.filter((day) => events.some((e) => onDay(e, day)));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="px-3 pb-10 wide:px-5">
        {waiting && (
          <div className="px-3">
            <Waiting />
          </div>
        )}
        {full.map((day) => (
          <section key={dayKey(day)} aria-label={dayTitle(day)} className="pt-3">
            <h2
              className={clsx(
                "sticky top-0 z-10 bg-page px-3 py-1.5",
                isToday(day) ? "font-semibold" : "text-soft",
              )}
            >
              {dayTitle(day)}
            </h2>
            <ul>
              {events
                .filter((e) => onDay(e, day))
                .map((event) => (
                  <li key={event.key}>
                    <EventLine
                      event={event}
                      color={colorOf(event.calendarId)}
                      current={current === event.key}
                      onOpen={() => onOpen(event)}
                    />
                  </li>
                ))}
            </ul>
          </section>
        ))}
        {!full.length && (
          <p className="px-3 pt-6 text-lg text-soft">Nothing in these four weeks.</p>
        )}
        <button type="button" className="btn btn-line mt-6 ml-3" onClick={onMore}>
          The next four weeks
        </button>
      </div>
    </div>
  );
}

/** Invitations without an answer, to deal with here. */
function Waiting() {
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.calendar.waiting.queryOptions(undefined, { refetchInterval: 60_000 }),
  );
  const { answer, answerInvitation } = useCalendarActions();
  const clock = useCalendarSettings()?.clock ?? "12";
  const [all, setAll] = useState(false);
  if (!data?.length) return null;
  return (
    <section className="mb-7" aria-label="Waiting for your answer">
      <h2 className="font-semibold">Waiting for your answer</h2>
      <ul className="mt-2 grid gap-4">
        {(all ? data : data.slice(0, 3)).map(({ eventId, messageId, threadId, title, start }) => (
          <li key={eventId ?? messageId}>
            <button
              type="button"
              className="block w-full rounded-md text-left hover:underline"
              onClick={() =>
                threadId ? go("today", threadId) : eventId && go("calendar", eventId)
              }
            >
              <span className="block truncate text-lg leading-snug font-semibold">{title}</span>
              <span className="block text-soft">
                {fullDay(start)} at {clockTime(start, clock)}
              </span>
            </button>
            <div className="mt-1.5">
              <AnswerButtons
                value={null}
                busy={answer.isPending || answerInvitation.isPending}
                onAnswer={(value) =>
                  messageId
                    ? answerInvitation.mutate({ messageId, answer: value })
                    : eventId && answer.mutate({ id: eventId, answer: value })
                }
              />
            </div>
          </li>
        ))}
      </ul>
      {data.length > 3 && !all && (
        <button type="button" className="link mt-3" onClick={() => setAll(true)}>
          {data.length - 3} more
        </button>
      )}
    </section>
  );
}

/** On a phone the day has no room for the invitations themselves, so it says that they are there. */
function WaitingLine({ onOpen }: { onOpen: () => void }) {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.calendar.waiting.queryOptions());
  if (!data?.length) return null;
  return (
    <button
      type="button"
      className="min-h-11 shrink-0 border-b px-4 text-left font-semibold"
      onClick={onOpen}
    >
      {data.length === 1
        ? "1 invitation waits for your answer"
        : `${data.length} invitations wait for your answer`}
    </button>
  );
}

/** Says when a calendar is not being kept up to date, because its events look current. */
function Troubles() {
  const { data } = useSources();
  const bad = data?.sources.find((s) => s.problem);
  if (!bad) return null;
  return (
    <p className="mx-4 mb-2 rounded-lg bg-hover px-4 py-2.5 text-pretty wide:mx-6">
      <span className="font-semibold text-ember">{bad.name}:</span> {bad.problem}{" "}
      <button type="button" className="link" onClick={() => go("settings", "calendar")}>
        Open the settings
      </button>
    </p>
  );
}

function NoCalendar() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="column arrive grid justify-items-start gap-4 pt-10 pb-16">
        <h1 className="flare text-3xl">Add your first calendar</h1>
        <p className="max-w-[60ch] text-lg text-pretty text-soft">
          Then your day shows here, invitations can be answered, and replies can offer times you
          really have free.
        </p>
        <AddCalendar />
      </div>
    </div>
  );
}
