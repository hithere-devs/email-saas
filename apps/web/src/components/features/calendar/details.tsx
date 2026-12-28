import { ArrowLeft, Check, Minus, Question, VideoCamera, X } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { personName, shortTime } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { Act, Acts } from "../../mail/answer";
import { useDesk } from "../../mail/desk";
import { AnswerButtons } from "./bits";
import { useCalendarActions, useCalendarSettings } from "./hooks";
import { answerWords, type EventDetails, repeatWords, whenLine } from "./lib";

const icons = { yes: Check, no: X, maybe: Question, none: Minus } as const;

/** Everything about one event on your side, with the mail that belongs to it. */
export function Details({
  id,
  original,
  onClose,
  onEdit,
}: {
  id: string;
  original: string;
  onClose: () => void;
  onEdit: (event: EventDetails) => void;
}) {
  const trpc = useTRPC();
  const { data, error } = useQuery(trpc.calendar.event.queryOptions({ id, original }));
  if (error)
    return (
      <div className="grid justify-items-start gap-4 px-5 pt-6 wide:px-10">
        <p className="text-lg">{error.message}</p>
        <button type="button" className="btn btn-line" onClick={onClose}>
          Back to the calendar
        </button>
      </div>
    );
  if (!data)
    return (
      <div className="grid gap-4 px-5 pt-8 wide:px-10" role="status" aria-label="Loading the event">
        <span className="wait h-6 w-3/4" />
        <span className="wait h-4 w-1/2" />
      </div>
    );
  return <Loaded key={`${id} ${original}`} event={data} onClose={onClose} onEdit={onEdit} />;
}

function Loaded({
  event,
  onClose,
  onEdit,
}: {
  event: EventDetails;
  onClose: () => void;
  onEdit: (event: EventDetails) => void;
}) {
  const clock = useCalendarSettings()?.clock ?? "12";
  const { view } = useDesk();
  const { remove, answer, release } = useCalendarActions();
  const [deleting, setDeleting] = useState(false);
  const [scope, setScope] = useState<"one" | "after" | "all">("one");
  const others = event.guests.filter((g) => !g.self);
  const series = Boolean(event.rules.length && event.original);
  const asked = !event.mine && event.answer !== null;
  const canEdit = event.canWrite && event.mine && !event.held;
  useKeys(
    view.kind === "context"
      ? {
          e: canEdit && (() => onEdit(event)),
          "#": event.canWrite && (() => setDeleting(true)),
        }
      : {},
    2,
  );
  const drop = (tell: boolean) =>
    remove.mutate(
      { id: event.id, original: event.original, scope: series ? scope : "all", tell },
      { onSuccess: onClose },
    );
  const people = others.length === 1 ? personName(others[0] as never) : `${others.length} people`;
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-6 wide:px-10 wide:pt-6">
        <button
          type="button"
          className="btn btn-text mb-3 -ml-2.5 px-2.5 wide:hidden"
          onClick={onClose}
        >
          <ArrowLeft size={16} aria-hidden="true" /> Calendar
        </button>
        <p className="flex items-center gap-2 text-soft">
          <span data-color={event.calendar.color} className="tag-dot" aria-hidden="true" />
          {event.calendar.name}
        </p>
        <h2 className="flare mt-2 text-2xl break-words">{event.title}</h2>
        <p className="mt-2.5 text-lg font-semibold">{whenLine(event, clock)}</p>
        {event.rules.length > 0 && <p className="text-soft">{repeatWords(event.rules)}</p>}
        {event.place && <p className="mt-2 text-pretty break-words">{event.place}</p>}
        {event.link && (
          <a
            href={event.link}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-line mt-3 max-w-full"
          >
            <VideoCamera size={17} aria-hidden="true" /> Join the call
          </a>
        )}
        {event.held && (
          <div className="mt-4 grid justify-items-start gap-2">
            <p className="text-pretty">
              You offered this time in an email. It is kept free until someone picks one, or for the
              days you chose in the settings.
            </p>
            <button
              type="button"
              className="btn btn-line"
              disabled={release.isPending}
              onClick={() => release.mutate({ id: event.id }, { onSuccess: onClose })}
            >
              Give back all times of this offer
            </button>
          </div>
        )}
        {asked && (
          <section className="mt-5" aria-label="Your answer">
            <p className="mb-2 font-semibold">
              {event.answer === "none" ? "Are you coming?" : "Your answer"}
            </p>
            <AnswerButtons
              value={event.answer}
              busy={answer.isPending}
              onAnswer={(value) =>
                answer.mutate({
                  id: event.id,
                  original: event.original,
                  answer: value,
                  scope: "all",
                })
              }
            />
            {series && (
              <p className="mt-2 text-sm text-soft">
                For every time it repeats.{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    answer.mutate({
                      id: event.id,
                      original: event.original,
                      answer: "no",
                      scope: "one",
                    })
                  }
                >
                  Say no to this one only
                </button>
              </p>
            )}
          </section>
        )}
        {(others.length > 0 || event.organizer) && (others.length > 0 || !event.mine) && (
          <section className="mt-6" aria-label="Who">
            <h3 className="text-sm text-soft">Who</h3>
            <ul className="mt-1 grid gap-1">
              {event.organizer && !event.mine && (
                <li className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate font-medium" title={event.organizer.address}>
                    {personName(event.organizer)}
                  </span>
                  <span className="shrink-0 text-sm text-soft">organizer</span>
                </li>
              )}
              {others
                .filter((g) => g.address !== event.organizer?.address || event.mine)
                .map((guest) => {
                  const Answer = icons[guest.answer];
                  return (
                    <li key={guest.address} className="flex min-w-0 items-baseline gap-2">
                      <Answer
                        size={13}
                        weight="bold"
                        aria-hidden="true"
                        className={clsx(
                          "shrink-0 translate-y-0.5",
                          guest.answer === "none" && "text-soft",
                        )}
                      />
                      <span className="truncate font-medium" title={guest.address}>
                        {personName(guest)}
                      </span>
                      <span className="shrink-0 text-sm text-soft">
                        {answerWords[guest.answer].toLowerCase()}
                        {guest.optional && ", does not have to come"}
                      </span>
                    </li>
                  );
                })}
            </ul>
            {others.some((g) => g.note) &&
              others
                .filter((g) => g.note)
                .map((g) => (
                  <p key={g.address} className="mt-2 text-pretty text-soft">
                    {personName(g)}: {g.note}
                  </p>
                ))}
          </section>
        )}
        {event.description && (
          <section className="mt-6" aria-label="Notes">
            <h3 className="text-sm text-soft">Notes</h3>
            <p className="letter mt-1 whitespace-pre-wrap">{event.description}</p>
          </section>
        )}
        <Mails title="Mail about this" mails={event.mails.about} />
        <Mails title="Recent mail with these people" mails={event.mails.people} />
      </div>
      {deleting ? (
        <div className="grid gap-3 border-t px-5 py-4 wide:px-10">
          <p className="font-semibold">
            {event.mine ? "Delete this event?" : "Take it off your calendar?"}
          </p>
          {series && (
            <fieldset className="flex flex-wrap gap-1.5">
              <legend className="sr-only">Which ones</legend>
              {(
                [
                  ["one", "Only this one"],
                  ["after", "This and later"],
                  ["all", "All of them"],
                ] as const
              ).map(([value, name]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scope === value}
                  className={clsx("btn", scope === value ? "btn-go" : "btn-line")}
                  onClick={() => setScope(value)}
                >
                  {name}
                </button>
              ))}
            </fieldset>
          )}
          <div className="flex flex-wrap gap-2">
            {event.mine && others.length > 0 && (
              <button
                type="button"
                className="btn btn-go"
                disabled={remove.isPending}
                onClick={() => drop(true)}
              >
                Delete and tell {people}
              </button>
            )}
            <button
              type="button"
              className={clsx("btn", event.mine && others.length ? "btn-line" : "btn-go")}
              disabled={remove.isPending}
              onClick={() => drop(false)}
            >
              {event.mine && others.length ? "Delete without telling them" : "Delete"}
            </button>
            <button type="button" className="btn btn-text" onClick={() => setDeleting(false)}>
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <Acts>
          {canEdit && <Act name="Change" keys="E" onClick={() => onEdit(event)} />}
          {event.canWrite && !event.held && (
            <Act name="Delete" keys="#" onClick={() => setDeleting(true)} />
          )}
          <span className="ml-auto max-wide:hidden">
            <Act name="Close" keys="Esc" onClick={onClose} />
          </span>
        </Acts>
      )}
    </>
  );
}

function Mails({ title, mails }: { title: string; mails: EventDetails["mails"]["about"] }) {
  if (!mails.length) return null;
  return (
    <section className="mt-6" aria-label={title}>
      <h3 className="text-sm text-soft">{title}</h3>
      <ul className="-mx-2 mt-1">
        {mails.map((mail) => (
          <li key={mail.id}>
            <button
              type="button"
              className="flex min-h-9 w-full items-baseline gap-3 rounded-md px-2 py-1.5 text-left hover:bg-hover pointer-coarse:min-h-11"
              onClick={() => go("today", mail.id)}
            >
              <span className="min-w-0 flex-1 truncate font-medium">{mail.subject}</span>
              <span className="shrink-0 text-sm text-soft">{shortTime(mail.lastMessageAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
