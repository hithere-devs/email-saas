import clsx from "clsx";
import { useCalendarSettings } from "./hooks";
import { clockTime, type Happening, timeRange } from "./lib";

/** How an event looks, by how certain it is. */
export const eventLook = (event: Happening, color: string, now = Date.now()) => ({
  "data-color": color,
  "data-loose":
    event.status === "tentative" ||
    event.answer === "none" ||
    event.answer === "maybe" ||
    event.free
      ? ""
      : undefined,
  "data-held": event.held ? "" : undefined,
  "data-declined": event.answer === "no" ? "" : undefined,
  "data-over": event.end.getTime() < now ? "" : undefined,
});
const said = (event: Happening) =>
  event.answer === "none"
    ? "Not answered yet"
    : event.answer === "maybe"
      ? "Maybe"
      : event.answer === "no"
        ? "Declined"
        : null;

/** An event inside the hours of a day. Small ones show the title only. */
export function EventBlock({
  event,
  color,
  current,
  height,
  onOpen,
  style,
}: {
  event: Happening;
  color: string;
  current: boolean;
  height: number;
  onOpen: () => void;
  style: React.CSSProperties;
}) {
  const clock = useCalendarSettings()?.clock ?? "12";
  const time = timeRange(event.start, event.end, clock);
  return (
    <button
      type="button"
      aria-current={current || undefined}
      aria-label={`${event.title}, ${time}${event.place ? `, ${event.place}` : ""}${said(event) ? `, ${said(event)}` : ""}`}
      title={`${event.title}\n${time}`}
      className="event absolute overflow-hidden px-1.5 py-0.5 text-sm leading-tight"
      style={style}
      onClick={(click) => {
        click.stopPropagation();
        onOpen();
      }}
      {...eventLook(event, color)}
    >
      <span
        className={clsx(
          "block font-semibold",
          height < 40 ? "truncate" : "line-clamp-2 break-words",
        )}
      >
        {event.title}
        {height < 40 && (
          <span className="ml-1.5 font-normal opacity-80">{clockTime(event.start, clock)}</span>
        )}
      </span>
      {height >= 40 && <span className="block truncate opacity-85">{time}</span>}
      {height >= 64 && event.place && (
        <span className="block truncate opacity-85">{event.place}</span>
      )}
    </button>
  );
}

/** An event on one line, for lists and whole days. */
export function EventLine({
  event,
  color,
  current,
  onOpen,
}: {
  event: Happening;
  color: string;
  current?: boolean;
  onOpen: () => void;
}) {
  const clock = useCalendarSettings()?.clock ?? "12";
  return (
    <button
      type="button"
      aria-current={current || undefined}
      className={clsx(
        "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left",
        current ? "field" : "hover:bg-hover",
        event.answer === "no" && "line-through opacity-60",
      )}
      onClick={onOpen}
    >
      <span className="w-[6.75rem] shrink-0 text-soft">
        {event.allDay ? "All day" : timeRange(event.start, event.end, clock)}
      </span>
      <span
        className="event size-3 shrink-0 rounded-[3px]!"
        aria-hidden="true"
        {...eventLook(event, color, 0)}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{event.title}</span>
        {(event.place || said(event) || event.held) && (
          <span className="block truncate text-sm text-soft">
            {[event.held && "Held for an offer", said(event), event.place]
              .filter(Boolean)
              .join(", ")}
          </span>
        )}
      </span>
    </button>
  );
}

/** Your answer: three choices, the one you gave standing out. */
export function AnswerButtons({
  value,
  busy,
  onAnswer,
}: {
  value: string | null;
  busy?: boolean;
  onAnswer: (answer: "yes" | "maybe" | "no") => void;
}) {
  return (
    <fieldset className="flex flex-wrap gap-1.5" disabled={busy}>
      <legend className="sr-only">Your answer</legend>
      {(
        [
          ["yes", "Yes"],
          ["maybe", "Maybe"],
          ["no", "No"],
        ] as const
      ).map(([answer, name]) => (
        <button
          key={answer}
          type="button"
          aria-pressed={value === answer}
          className={clsx("btn min-w-16", value === answer ? "btn-go" : "btn-line")}
          onClick={() => onAnswer(answer)}
        >
          {name}
        </button>
      ))}
    </fieldset>
  );
}

/** A native list of choices. It opens the way each device is used to, also on a phone. */
export function Pick<T extends string | number>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const known = options.some(([v]) => v === value);
  return (
    <select
      aria-label={label}
      className={clsx("input w-auto! max-w-full pr-8!", className)}
      value={String(value)}
      onChange={(event) => {
        const picked = options.find(([v]) => String(v) === event.target.value);
        if (picked) onChange(picked[0]);
      }}
    >
      {!known && <option value={String(value)}>{String(value)}</option>}
      {options.map(([v, text]) => (
        <option key={String(v)} value={String(v)} className="bg-sheet text-ink">
          {text}
        </option>
      ))}
    </select>
  );
}
