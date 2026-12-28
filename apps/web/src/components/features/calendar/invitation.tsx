import { CalendarBlank, VideoCamera } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { format } from "date-fns";
import { useId, useState } from "react";
import { personName } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useDesk } from "../../mail/desk";
import { AnswerButtons, eventLook } from "./bits";
import "./calendar.css";
import { useCalendarActions, useCalendarOn, useCalendarSettings, useCalendars } from "./hooks";
import {
  answerWords,
  clockTime,
  dayKey,
  type Invitation,
  repeatWords,
  timeRange,
  whenLine,
  zoneWords,
} from "./lib";

/** On top of a message that carries an invitation. Nothing at all for every other message. */
export function InvitationCard({ messageId }: { messageId: string }) {
  const on = useCalendarOn();
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.calendar.invitation.queryOptions({ messageId }, { enabled: on, staleTime: 30_000 }),
  );
  const [show, setShow] = useState(false);
  if (!on || !data) return null;
  if (data.hidden && !show)
    return (
      <p className="mb-4 text-soft">
        You answered {answerWords[data.answer ?? "none"].toLowerCase()} to this invitation.{" "}
        <button type="button" className="link text-ink" onClick={() => setShow(true)}>
          Show it
        </button>
      </p>
    );
  return <Card key={data.messageId} invitation={data} />;
}

const headings: Record<Invitation["state"], string> = {
  open: "Invitation",
  own: "Your event",
  file: "Event",
  over: "This has passed",
  old: "There is a newer version",
  cancelled: "Cancelled",
  answer: "Answer",
  proposal: "Another time",
  stranger: "Not from the organizer",
};

function Card({ invitation }: { invitation: Invitation }) {
  const { state, messageId, clashes, organizer, guests, said } = invitation;
  const settings = useCalendarSettings();
  const clock = settings?.clock ?? "12";
  const { colorOf, any } = useCalendars();
  const { answerInvitation, propose, addFromMail, change } = useCalendarActions();
  const [note, setNote] = useState("");
  const [noting, setNoting] = useState(false);
  const [proposing, setProposing] = useState(false);
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const quiet = ["over", "old", "cancelled", "stranger"].includes(state);
  const repeats = repeatWords(invitation.rules);
  const day = invitation.around.filter(
    (h) => !h.allDay && dayKey(h.start) === dayKey(invitation.start),
  );
  const answerWord = said && answerWords[said.answer].toLowerCase();
  return (
    <section
      aria-label={`Invitation: ${invitation.title}`}
      className="mb-6 rounded-lg border bg-sheet p-4 wide:p-5"
    >
      <div className="flex gap-4">
        <p
          aria-hidden="true"
          className={clsx(
            "grid h-15 w-13 shrink-0 content-center justify-items-center rounded-md leading-none",
            quiet ? "bg-hover text-soft" : "field",
          )}
        >
          <span className="text-xs font-semibold">{format(invitation.start, "MMM")}</span>
          <span className="flare mt-1 text-2xl leading-none!">{format(invitation.start, "d")}</span>
        </p>
        <div className="min-w-0 flex-1">
          <p
            className={clsx(
              "text-sm",
              state === "stranger" || state === "cancelled"
                ? "font-semibold text-ember"
                : "text-soft",
            )}
          >
            {headings[state]}
            {invitation.onlyOne && state === "open" && ", for one time of a series"}
          </p>
          <h3
            className={clsx(
              "text-lg leading-snug font-semibold text-balance break-words",
              state === "cancelled" && "line-through",
            )}
          >
            {invitation.title}
          </h3>
          <p className="mt-1 font-medium">{whenLine(invitation, clock)}</p>
          {invitation.before && (
            <p className="text-soft">
              Moved. It was {format(invitation.before, "EEEE d MMMM")} at{" "}
              {clockTime(invitation.before, clock)}.
            </p>
          )}
          {!invitation.allDay &&
            invitation.timeZone !== "UTC" &&
            zoneWords(invitation.timeZone) !== zoneWords(here) && (
              <p className="text-soft">
                Your time. They planned it in {zoneWords(invitation.timeZone)}.
              </p>
            )}
          {repeats && <p className="text-soft">{repeats}</p>}
          {invitation.place && <p className="mt-1 text-pretty break-words">{invitation.place}</p>}
          {invitation.link && !quiet && (
            <a
              href={invitation.link}
              target="_blank"
              rel="noopener noreferrer"
              className="link mt-1 inline-flex items-center gap-1.5"
            >
              <VideoCamera size={16} aria-hidden="true" /> Join the call
            </a>
          )}
          {(organizer || guests.length > 0) && !["answer", "proposal"].includes(state) && (
            <p className="mt-1.5 text-soft">
              {organizer && (
                <>
                  From <span className="font-medium text-ink">{personName(organizer)}</span>
                </>
              )}
              {guests.filter((g) => g.address !== organizer?.address).length > 0 && (
                <>
                  {organizer ? ", with " : "With "}
                  {guests
                    .filter((g) => g.address !== organizer?.address)
                    .slice(0, 6)
                    .map(
                      (g) =>
                        `${personName(g)}${g.answer === "none" ? "" : ` (${answerWords[g.answer].toLowerCase()})`}`,
                    )
                    .join(", ")}
                  {guests.length > 7 && ` and ${guests.length - 7} more`}
                </>
              )}
            </p>
          )}
        </div>
      </div>

      {state === "answer" && said && (
        <p className="mt-3 text-lg text-pretty">
          <span className="font-semibold">{personName(said)}</span>{" "}
          {said.answer === "yes"
            ? "is coming."
            : said.answer === "no"
              ? "can't make it."
              : said.answer === "maybe"
                ? "might come."
                : `answered: ${answerWord}`}
          {invitation.stranger && " This came from another address, so your event was not changed."}
        </p>
      )}
      {state === "stranger" && (
        <p className="mt-3 text-pretty">
          This says it changes an event of {organizer ? personName(organizer) : "someone else"}, but{" "}
          <span className="font-semibold">{invitation.from.address}</span> did not send the
          invitation. Nothing was changed on your calendar.
        </p>
      )}
      {state === "old" && invitation.newer && (
        <button
          type="button"
          className="btn btn-line mt-3"
          onClick={() => go("today", invitation.newer)}
        >
          Open the newer one
        </button>
      )}
      {state === "proposal" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {invitation.eventId ? (
            <button
              type="button"
              className="btn btn-go"
              disabled={change.isPending || change.isSuccess}
              onClick={() =>
                change.mutate({
                  id: invitation.eventId ?? "",
                  scope: "all",
                  tell: true,
                  patch: { when: { allDay: false, start: invitation.start, end: invitation.end } },
                })
              }
            >
              {change.isSuccess ? "Moved" : "Move it there and tell everyone"}
            </button>
          ) : (
            <p className="text-soft">The event is no longer on your calendar.</p>
          )}
          {change.error && <Problem text={change.error.message} />}
        </div>
      )}

      {(state === "open" || state === "file") && (
        <>
          <Clashes clashes={clashes} day={day} colorOf={colorOf} known={any} />
          {state === "file" ? (
            invitation.eventId ? (
              <OnCalendar id={invitation.eventId} name={invitation.calendar} />
            ) : (
              <button
                type="button"
                className="btn btn-go mt-4"
                disabled={addFromMail.isPending}
                onClick={() => addFromMail.mutate({ messageId })}
              >
                Put it on my calendar
              </button>
            )
          ) : (
            <div className="mt-4 grid gap-3 border-t pt-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
                <span className="font-semibold">
                  {invitation.answer ? "Your answer" : "Are you coming?"}
                </span>
                <AnswerButtons
                  value={invitation.answer}
                  busy={answerInvitation.isPending}
                  onAnswer={(answer) => answerInvitation.mutate({ messageId, answer, note })}
                />
              </div>
              {noting ? (
                <label className="grid gap-1.5">
                  <span className="text-soft">
                    A few words for {organizer ? personName(organizer) : "them"}. They go along with
                    your answer.
                  </span>
                  <input
                    // biome-ignore lint/a11y/noAutofocus: it opens to be written in
                    autoFocus
                    className="input"
                    maxLength={1000}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    onKeyDown={(event) => event.key === "Escape" && event.stopPropagation()}
                  />
                </label>
              ) : proposing ? (
                <Propose
                  invitation={invitation}
                  error={propose.error?.message}
                  busy={propose.isPending}
                  onCancel={() => setProposing(false)}
                  onSend={(start, end, words) =>
                    propose.mutate(
                      { messageId, start, end, note: words },
                      { onSuccess: () => setProposing(false) },
                    )
                  }
                />
              ) : (
                <span className="flex flex-wrap gap-x-5 gap-y-1">
                  <button
                    type="button"
                    className="link pointer-coarse:min-h-11"
                    onClick={() => setNoting(true)}
                  >
                    Add a note
                  </button>
                  {organizer && !invitation.allDay && (
                    <button
                      type="button"
                      className="link pointer-coarse:min-h-11"
                      onClick={() => setProposing(true)}
                    >
                      Propose another time
                    </button>
                  )}
                  {invitation.eventId && (
                    <button
                      type="button"
                      className="link pointer-coarse:min-h-11"
                      onClick={() => go("calendar", invitation.eventId)}
                    >
                      Show on the calendar
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
        </>
      )}
      {state === "own" && invitation.eventId && (
        <OnCalendar id={invitation.eventId} name={invitation.calendar} />
      )}
    </section>
  );
}

const Problem = ({ text }: { text: string }) => (
  <p role="alert" className="font-medium text-pretty text-ember">
    {text}
  </p>
);

const OnCalendar = ({ id, name }: { id: string; name: string | null }) => (
  <p className="mt-3 text-soft">
    On your calendar{name && ` ${name}`}.{" "}
    <button type="button" className="link text-ink" onClick={() => go("calendar", id)}>
      Show it
    </button>
  </p>
);

/** What else is on that day, so the answer does not need a look at the calendar. */
function Clashes({
  clashes,
  day,
  colorOf,
  known,
}: {
  clashes: Invitation["clashes"];
  day: Invitation["around"];
  colorOf: (id: string) => string;
  known: boolean | undefined;
}) {
  const clock = useCalendarSettings()?.clock ?? "12";
  if (known === false)
    return (
      <p className="mt-3 text-pretty text-soft">
        No calendar is connected, so there is nothing to compare it with.{" "}
        <button type="button" className="link text-ink" onClick={() => go("settings", "calendar")}>
          Add one
        </button>
      </p>
    );
  const others = day.filter((h) => !clashes.some((c) => c.key === h.key));
  return (
    <div className="mt-3">
      {clashes.length > 0 ? (
        <p className="font-semibold text-pretty text-ember">
          At the same time:{" "}
          {clashes.map((h) => `${h.title}, ${timeRange(h.start, h.end, clock)}`).join("; ")}
        </p>
      ) : (
        <p className="flex items-center gap-1.5">
          <CalendarBlank size={16} aria-hidden="true" className="text-soft" /> You are free then.
        </p>
      )}
      {others.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Also that day">
          {others.slice(0, 6).map((h) => (
            <li
              key={h.key}
              className="event max-w-full truncate px-2 py-0.5 text-sm"
              {...eventLook(h, colorOf(h.calendarId), 0)}
            >
              {clockTime(h.start, clock)} {h.title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Times that are free, to ask for one of them instead. */
function Propose({
  invitation,
  error,
  busy,
  onCancel,
  onSend,
}: {
  invitation: Invitation;
  error?: string;
  busy: boolean;
  onCancel: () => void;
  onSend: (start: Date, end: Date, note: string) => void;
}) {
  const trpc = useTRPC();
  const { boxes } = useDesk();
  const length = Math.round((invitation.end.getTime() - invitation.start.getTime()) / 60_000);
  const { data } = useQuery(
    trpc.calendar.free.queryOptions({ length: Math.min(480, Math.max(10, length)) }),
  );
  const [at, setAt] = useState("");
  const [note, setNote] = useState("");
  const clock = useCalendarSettings()?.clock ?? "12";
  const id = useId();
  const start = at ? new Date(at) : null;
  return (
    <div className="grid gap-3">
      <p className="font-semibold">When would suit you better?</p>
      <div className="flex flex-wrap gap-1.5">
        {data?.suggested.map((time) => {
          const value = format(time, "yyyy-MM-dd'T'HH:mm");
          return (
            <button
              key={value}
              type="button"
              aria-pressed={at === value}
              className={clsx("btn", at === value ? "btn-go" : "btn-line")}
              onClick={() => setAt(value)}
            >
              {format(time, "EEE d MMM")}, {clockTime(time, clock)}
            </button>
          );
        })}
      </div>
      <label className="grid gap-1.5" htmlFor={id}>
        <span className="text-soft">Or another time</span>
        <input
          id={id}
          type="datetime-local"
          className="input w-auto! justify-self-start"
          value={at}
          onChange={(event) => setAt(event.target.value)}
        />
      </label>
      <label className="grid gap-1.5">
        <span className="text-soft">A few words, if you like</span>
        <input
          className="input"
          maxLength={1000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      {error && <Problem text={error} />}
      <span className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-go"
          disabled={!start || busy || !boxes.length}
          onClick={() => start && onSend(start, new Date(start.getTime() + length * 60_000), note)}
        >
          Ask {invitation.organizer ? personName(invitation.organizer) : "them"}
        </button>
        <button type="button" className="btn btn-text" onClick={onCancel}>
          Cancel
        </button>
      </span>
      <p className="text-sm text-soft">Until they answer it stays on your calendar as a maybe.</p>
    </div>
  );
}
