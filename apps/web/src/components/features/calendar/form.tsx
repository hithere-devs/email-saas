import { addMinutes, format, set, startOfHour } from "date-fns";
import { useId, useMemo, useState } from "react";
import type { Person } from "@/lib/trpc";
import { usePreferences } from "@/lib/use-preferences";
import { Options, Switch } from "../../mail/controls";
import { PeopleField } from "../../mail/people-field";
import { Pick } from "./bits";
import { useCalendarActions, useCalendarSettings, useCalendars } from "./hooks";
import {
  dayKey,
  type EventDetails,
  fromKey,
  minutesWords,
  otherClock,
  type Repeating,
  repeatingOf,
  repeatWords,
  ruleOf,
  zoneWords,
} from "./lib";

export type NewEvent = {
  start?: Date;
  end?: Date;
  allDay?: boolean;
  title?: string;
  guests?: Person[];
  threadId?: string;
};
type Fields = {
  title: string;
  allDay: boolean;
  day: string;
  from: string;
  lastDay: string;
  to: string;
  place: string;
  description: string;
  guests: (Person & { optional?: boolean })[];
  repeat: Repeating | null | "keep";
  calendarId: string;
  videoLink: boolean;
  free: boolean;
  remind: number | null;
};
const clockOf = (date: Date) => format(date, "HH:mm");
const nextHour = () => addMinutes(startOfHour(new Date()), 60);
const presets = [
  ["never", "Does not repeat"],
  ["DAILY", "Every day"],
  ["workdays", "Every working day"],
  ["WEEKLY", "Every week"],
  ["two", "Every 2 weeks"],
  ["MONTHLY", "Every month"],
  ["YEARLY", "Every year"],
] as const;
const reminders = [
  [-1, "As usual"],
  [0, "None"],
  [5, "5 minutes before"],
  [10, "10 minutes before"],
  [30, "30 minutes before"],
  [60, "1 hour before"],
  [1440, "1 day before"],
] as const;

/** A new event, or a change to one. Guests only hear of it from a button that says so. */
export function EventForm({
  event,
  start,
  onClose,
  onSaved,
}: {
  event?: EventDetails;
  start?: NewEvent;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const settings = useCalendarSettings();
  const { timeZone } = usePreferences();
  const { writable, all } = useCalendars();
  const { create, change } = useCalendarActions();
  const target = all.find((c) => c.id === (event?.calendar.id ?? settings?.newIn));
  const initial = useMemo<Fields>(() => {
    const from = event?.start ?? start?.start ?? nextHour();
    const to = event?.end ?? start?.end ?? addMinutes(from, settings?.length ?? 30);
    const repeat = event ? repeatingOf(event.rules) : null;
    return {
      title: event?.title ?? start?.title ?? "",
      allDay: event?.allDay ?? start?.allDay ?? false,
      day: event?.day ?? dayKey(from),
      from: clockOf(event?.allDay ? set(from, { hours: 9 }) : from),
      lastDay: event?.lastDay ?? dayKey(event?.allDay ? from : to),
      to: clockOf(event?.allDay ? set(from, { hours: 10 }) : to),
      place: event?.place ?? "",
      description: event?.description ?? "",
      guests:
        event?.guests
          .filter((g) => !g.self)
          .map(({ name, address, optional }) => ({ name, address, optional })) ??
        start?.guests ??
        [],
      repeat: repeat === "other" ? "keep" : repeat,
      calendarId: event?.calendar.id ?? "",
      videoLink: event ? Boolean(event.link) : false,
      free: event?.free ?? false,
      remind: event?.remindBefore ?? null,
    };
  }, [event, start, settings]);
  const [fields, setFields] = useState(initial);
  const [scope, setScope] = useState<"one" | "after" | "all">("one");
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const edit = (patch: Partial<Fields>) => {
    setProblem(null);
    setFields((now) => ({ ...now, ...patch }));
  };
  const series = Boolean(event?.rules.length && event.original);
  const calendarId = fields.calendarId || (target?.canWrite ? target.id : (writable[0]?.id ?? ""));
  const isGoogle = all.find((c) => c.id === calendarId)?.kind === "google";
  const wantsLink = event
    ? fields.videoLink
    : fields.videoLink || Boolean(settings?.videoLink && fields.guests.length && isGoogle);
  const { guests } = fields;
  const hadGuests = Boolean(event?.guests.some((g) => !g.self));
  const busy = create.isPending || change.isPending;

  const at = (day: string, time: string) => new Date(`${day}T${time}`);
  /** Moving the start takes the end along, so the length stays. */
  const moveStart = (patch: { day?: string; from?: string }) => {
    const before = at(fields.day, fields.from);
    const length = at(fields.lastDay, fields.to).getTime() - before.getTime();
    const day = patch.day ?? fields.day;
    const next = at(day, patch.from ?? fields.from);
    if (Number.isNaN(next.getTime())) return edit(patch);
    if (fields.allDay) {
      const days = Math.round(
        (fromKey(fields.lastDay).getTime() - fromKey(fields.day).getTime()) / 86_400_000,
      );
      const last = fromKey(day);
      last.setDate(last.getDate() + Math.max(0, days));
      return edit({ ...patch, lastDay: dayKey(last) });
    }
    const end = new Date(next.getTime() + Math.max(length, 5 * 60_000));
    edit({ ...patch, lastDay: dayKey(end), to: clockOf(end) });
  };

  const save = async (tell: boolean) => {
    const title = fields.title.trim();
    if (!title) return setProblem("Give it a name first.");
    const from = at(fields.day, fields.from);
    const to = at(fields.lastDay, fields.to);
    if (
      !fields.day ||
      !fields.lastDay ||
      (!fields.allDay && Number.isNaN(from.getTime() + to.getTime()))
    )
      return setProblem("Choose when it is.");
    if (fields.allDay ? fields.lastDay < fields.day : to <= from)
      return setProblem("It ends before it starts.");
    const when = fields.allDay
      ? { allDay: true as const, day: fields.day, lastDay: fields.lastDay }
      : { allDay: false as const, start: from, end: to };
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const timed = !(["day", "from", "lastDay", "to", "allDay"] as const).every((key) =>
      same(fields[key], initial[key]),
    );
    const repeat = fields.repeat && fields.repeat !== "keep" ? ruleOf(fields.repeat) : null;
    try {
      if (!event) {
        const made = await create.mutateAsync({
          title,
          when,
          timeZone,
          repeat,
          guests,
          place: fields.place.trim(),
          description: fields.description.trim(),
          free: fields.free,
          remindBefore: fields.remind,
          videoLink: wantsLink && isGoogle,
          calendarId: calendarId || undefined,
          threadId: start?.threadId,
          tell,
        });
        return onSaved(made.id);
      }
      const { id } = await change.mutateAsync({
        id: event.id,
        original: event.original,
        scope: series ? scope : "all",
        tell,
        patch: {
          ...(title !== event.title && { title }),
          ...(timed && { when, timeZone }),
          ...(!same(fields.place, initial.place) && { place: fields.place.trim() }),
          ...(!same(fields.description, initial.description) && {
            description: fields.description.trim(),
          }),
          ...(!same(fields.guests, initial.guests) && { guests }),
          ...(fields.repeat !== "keep" &&
            !same(fields.repeat, initial.repeat) &&
            !(series && scope === "one") && { repeat }),
          ...(fields.free !== initial.free && { free: fields.free }),
          ...(fields.remind !== initial.remind && { remindBefore: fields.remind }),
          ...(isGoogle && wantsLink !== initial.videoLink && { videoLink: wantsLink }),
        },
      });
      onSaved(id);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "It was not saved. Try again.");
    }
  };

  const people = `${guests.length} ${guests.length === 1 ? "person" : "people"}`;
  const row = "grid gap-1.5";
  const name = "text-sm font-medium text-soft";
  const { repeat } = fields;
  const preset =
    repeat === "keep"
      ? "keep"
      : !repeat
        ? "never"
        : repeat.every === "WEEKLY" && repeat.interval === 1 && repeat.days.length === 5
          ? "workdays"
          : repeat.every === "WEEKLY" && repeat.interval === 2 && repeat.days.length < 2
            ? "two"
            : repeat.interval === 1 && repeat.days.length < 2
              ? repeat.every
              : "keep";
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(submit) => {
        submit.preventDefault();
        // Enter in a field never tells anyone. That takes a press on the button.
        if (!guests.length && !hadGuests) save(false);
      }}
      onKeyDown={(key) => {
        if (key.key !== "Escape") return;
        key.stopPropagation();
        onClose();
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-6 wide:px-8 wide:pt-6">
        <h2 className="flare text-2xl">{event ? "Change event" : "New event"}</h2>
        <div className="sheet mt-4 grid gap-4 rounded-lg p-4 shadow-sheet">
          <input
            // biome-ignore lint/a11y/noAutofocus: a new event starts with its name
            autoFocus={!event}
            aria-label="Name"
            placeholder="What is it?"
            maxLength={300}
            className="input text-xl! font-semibold"
            value={fields.title}
            onChange={(e) => edit({ title: e.target.value })}
          />
          <div className={row}>
            <span className="flex items-center justify-between">
              <span className={name}>
                When
                {fields.day && !Number.isNaN(fromKey(fields.day).getTime()) && (
                  <span className="ml-2 text-ink">{format(fromKey(fields.day), "EEEE")}</span>
                )}
              </span>
              <span className="flex items-center gap-2.5 text-sm">
                Whole day
                <Switch
                  label="Whole day"
                  on={fields.allDay}
                  onChange={(allDay) =>
                    edit({ allDay, ...(allDay ? {} : { lastDay: fields.day }) })
                  }
                />
              </span>
            </span>
            <span className="flex items-center gap-2">
              <input
                type="date"
                aria-label="Starts on"
                className="input w-auto! min-w-0 flex-1 px-2.5!"
                value={fields.day}
                onChange={(e) => moveStart({ day: e.target.value })}
              />
              {!fields.allDay && (
                <input
                  type="time"
                  aria-label="Starts at"
                  className="input w-auto! px-2.5!"
                  value={fields.from}
                  onChange={(e) => moveStart({ from: e.target.value })}
                />
              )}
            </span>
            <span className="flex items-center gap-2">
              <input
                type="date"
                aria-label={fields.allDay ? "Last day" : "Ends on"}
                className="input w-auto! min-w-0 flex-1 px-2.5!"
                min={fields.day}
                value={fields.lastDay}
                onChange={(e) => edit({ lastDay: e.target.value })}
              />
              {!fields.allDay && (
                <input
                  type="time"
                  aria-label="Ends at"
                  className="input w-auto! px-2.5!"
                  value={fields.to}
                  onChange={(e) => edit({ to: e.target.value })}
                />
              )}
            </span>
            {!fields.allDay &&
              event &&
              event.timeZone !== "UTC" &&
              otherClock(event.timeZone, event.start) && (
                <span className="text-sm text-soft">
                  Planned in {zoneWords(event.timeZone)}. Shown in yours.
                </span>
              )}
          </div>
          {!(series && scope === "one") && (
            <div className={row}>
              <span className={name}>Repeats</span>
              <Pick
                label="Repeats"
                className="w-full!"
                value={preset as string}
                options={[
                  ...(preset === "keep"
                    ? [["keep", (event && repeatWords(event.rules)) ?? "In its own way"] as const]
                    : []),
                  ...presets,
                ]}
                onChange={(value) => {
                  const base = { interval: 1, days: [], until: null, count: null };
                  const next: Fields["repeat"] =
                    value === "keep"
                      ? "keep"
                      : value === "never"
                        ? null
                        : value === "workdays"
                          ? { ...base, every: "WEEKLY", days: [1, 2, 3, 4, 5] }
                          : value === "two"
                            ? { ...base, every: "WEEKLY", interval: 2 }
                            : { ...base, every: value as Repeating["every"] };
                  edit({ repeat: next });
                }}
              />
              {repeat && repeat !== "keep" && (
                <label className="flex flex-wrap items-center gap-2">
                  <span className="text-soft">until</span>
                  <input
                    type="date"
                    aria-label="Repeats until"
                    className="input w-auto! flex-1"
                    min={fields.day}
                    value={repeat.until ?? ""}
                    onChange={(e) =>
                      edit({ repeat: { ...repeat, until: e.target.value || null, count: null } })
                    }
                  />
                </label>
              )}
            </div>
          )}
          <div className="-mx-4 border-t">
            <PeopleField
              label="Who"
              people={guests}
              onChange={(list) =>
                edit({
                  guests: list.map((p) => guests.find((g) => g.address === p.address) ?? p),
                })
              }
            />
          </div>
          <label className={row}>
            <span className={name}>Where</span>
            <input
              className="input"
              maxLength={500}
              placeholder="A place or a link"
              value={fields.place}
              onChange={(e) => edit({ place: e.target.value })}
            />
          </label>
          {isGoogle && (
            <span className="flex items-center justify-between gap-4">
              <span id={`${id}-link`}>Google Meet link</span>
              <Switch
                label="Google Meet link"
                on={wantsLink}
                onChange={(videoLink) => edit({ videoLink })}
              />
            </span>
          )}
          <label className={row}>
            <span className={name}>Notes</span>
            <textarea
              className="input field-sizing-content min-h-20 resize-none leading-normal"
              maxLength={8000}
              value={fields.description}
              onChange={(e) => edit({ description: e.target.value })}
            />
          </label>
          {more ? (
            <>
              {!event && writable.length > 1 && (
                <div className={row}>
                  <span className={name}>Calendar</span>
                  <Pick
                    label="Calendar"
                    className="w-full!"
                    value={calendarId}
                    options={writable.map((c) => [c.id, c.name] as const)}
                    onChange={(calendarId) => edit({ calendarId })}
                  />
                </div>
              )}
              <div className={row}>
                <span className={name}>Reminder</span>
                <Pick
                  label="Reminder"
                  className="w-full!"
                  value={fields.remind ?? -1}
                  options={
                    fields.remind === null || reminders.some(([m]) => m === fields.remind)
                      ? reminders
                      : [
                          [fields.remind, `${minutesWords(fields.remind)} before`] as const,
                          ...reminders,
                        ]
                  }
                  onChange={(minutes) => edit({ remind: minutes < 0 ? null : minutes })}
                />
              </div>
              <span className="flex items-center justify-between gap-4">
                <span>Makes me busy</span>
                <Switch
                  label="Makes me busy"
                  on={!fields.free}
                  onChange={(on) => edit({ free: !on })}
                />
              </span>
            </>
          ) : (
            <button type="button" className="link justify-self-start" onClick={() => setMore(true)}>
              {!event && writable.length > 1 ? "Calendar, reminder and more" : "Reminder and more"}
            </button>
          )}
        </div>
        {series && (
          <div className="mt-5">
            <p className="mb-2 font-semibold">What should change?</p>
            <Options
              label="What should change"
              options={
                [
                  ["one", "Only this one"],
                  ["after", "This and later ones"],
                  ["all", "All of them"],
                ] as const
              }
              value={scope}
              onChange={setScope}
            />
          </div>
        )}
      </div>
      <div className="grid gap-2 border-t px-5 py-3 wide:px-8">
        {problem && (
          <p role="alert" className="font-medium text-pretty text-ember">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {guests.length || hadGuests ? (
            <>
              <button
                type="button"
                className="btn btn-go"
                disabled={busy}
                onClick={() => save(true)}
              >
                {event ? "Save and tell the guests" : `Save and invite ${people}`}
              </button>
              <button
                type="button"
                className="btn btn-line"
                disabled={busy}
                onClick={() => save(false)}
              >
                Save without telling {guests.length === 1 ? "them" : "anyone"}
              </button>
            </>
          ) : (
            <button type="submit" className="btn btn-go px-5" disabled={busy}>
              {busy ? "Saving" : "Save"}
            </button>
          )}
          <button type="button" className="btn btn-text" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}
