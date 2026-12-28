import clsx from "clsx";
import { format, isToday, startOfDay } from "date-fns";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EventBlock, eventLook } from "./bits";
import { useCalendarSettings } from "./hooks";
import { clockTime, dayKey, dayTitle, type Happening, minuteOfDay, onDay, placeOnDay } from "./lib";

/** The time now, moving along by itself. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** One day or a week, hour by hour. Pressing an empty hour plans something there. */
export function Hours({
  days,
  events,
  colorOf,
  current,
  onOpen,
  onNew,
  onDay: openDay,
}: {
  days: Date[];
  events: Happening[];
  colorOf: (calendarId: string) => string;
  current: string | null;
  onOpen: (event: Happening) => void;
  onNew: (start: Date) => void;
  onDay: (day: Date) => void;
}) {
  const settings = useCalendarSettings();
  const clock = settings?.clock ?? "12";
  const now = useNow();
  const scroller = useRef<HTMLDivElement>(null);
  const week = days.length > 1;
  const first = days[0] ?? now;
  const whole = events.filter((e) => e.allDay && days.some((d) => onDay(e, d)));

  // It opens where the day begins, or a little before now. After that it stays where it is put.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const box = scroller.current;
    const hours = box?.querySelector<HTMLElement>(".hours");
    if (!box || !hours || placed.current || !settings) return;
    placed.current = true;
    const opens = Math.min(...settings.hours.filter((d) => d.on).map((d) => d.from), 1440);
    const start = days.some((day) => isToday(day))
      ? Math.min(
          now.getHours() * 60 - 60,
          opens === 1440 ? 1440 : Math.max(opens, now.getHours() * 60 - 90),
        )
      : opens === 1440
        ? 480
        : opens;
    box.scrollTop = (hours.clientHeight * Math.max(0, start - 30)) / 1440;
  }, [settings, days, now]);

  const columns = {
    gridTemplateColumns: `${clock === "24" ? "3.1rem" : "3.4rem"} repeat(${days.length}, minmax(0, 1fr))`,
  };
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="sticky top-0 z-10 border-b bg-page">
        {week && (
          <div className="grid" style={columns}>
            <span />
            {days.map((day) => (
              <button
                key={dayKey(day)}
                type="button"
                className="px-1 pt-1.5 pb-1.5 text-center hover:bg-hover"
                aria-label={dayTitle(day)}
                onClick={() => openDay(day)}
              >
                <span
                  className={clsx(
                    "inline-flex items-baseline gap-1.5 rounded-md px-2 py-0.5",
                    isToday(day) ? "field font-semibold" : "text-soft",
                  )}
                >
                  {format(day, "EEE")}
                  <span className="font-semibold text-ink">{format(day, "d")}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {whole.length > 0 && (
          <div className="grid py-1" style={columns}>
            <span className="pt-1 pr-2 text-right text-xs text-soft">all day</span>
            {days.map((day, index) => (
              <div key={dayKey(day)} className="grid min-w-0 content-start gap-0.5 px-px">
                {whole
                  .filter((e) => onDay(e, day))
                  .map((event) => {
                    const starts = event.day === dayKey(day) || index === 0;
                    return (
                      <button
                        key={event.key}
                        type="button"
                        aria-current={current === event.key || undefined}
                        className="event min-h-6 truncate px-1.5 text-sm font-semibold pointer-coarse:min-h-9"
                        onClick={() => onOpen(event)}
                        {...eventLook(event, colorOf(event.calendarId))}
                      >
                        {starts ? event.title : <span className="sr-only">{event.title}</span>}
                      </button>
                    );
                  })}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="relative grid" style={columns}>
        <div className="hours bg-none!" aria-hidden="true">
          {Array.from({ length: 23 }, (_, i) => i + 1).map((hour) => (
            <span
              key={hour}
              className="absolute w-[3rem] -translate-y-1/2 pr-2 text-right text-xs text-soft"
              style={{ top: `calc(${hour * 60} * 100% / 1440)` }}
            >
              {minuteOfDay(hour * 60, clock)}
            </span>
          ))}
        </div>
        {days.map((day) => {
          const open = settings?.hours[day.getDay()];
          const from = open?.on ? open.from : 1440;
          const to = open?.on ? open.to : 1440;
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: New event and N do the same with the keyboard
            // biome-ignore lint/a11y/useKeyWithClickEvents: New event and N do the same with the keyboard
            <div
              key={dayKey(day)}
              data-day={dayKey(day)}
              className="hours relative border-l"
              onClick={(click) => {
                const box = click.currentTarget.getBoundingClientRect();
                const minutes = ((click.clientY - box.top) / box.height) * 1440;
                const at = startOfDay(day);
                at.setMinutes(Math.floor(minutes / 30) * 30);
                onNew(at);
              }}
            >
              <span
                className="hours-off pointer-events-none absolute inset-x-0 top-0"
                style={{ height: `calc(${from} * 100% / 1440)` }}
              />
              <span
                className="hours-off pointer-events-none absolute inset-x-0 bottom-0"
                style={{ height: `calc(${1440 - to} * 100% / 1440)` }}
              />
              {placeOnDay(events, day).map(({ event, top, height, column, of }) => (
                <EventBlock
                  key={event.key}
                  event={event}
                  color={colorOf(event.calendarId)}
                  current={current === event.key}
                  height={height}
                  onOpen={() => onOpen(event)}
                  style={{
                    top: `calc(${top} * 100% / 1440)`,
                    height: `calc(${height} * 100% / 1440 - 1px)`,
                    left: `calc(${(column * 100) / of}% + 2px)`,
                    width: `calc(${100 / of}% - 5px)`,
                  }}
                />
              ))}
              {isToday(day) && (
                <span
                  className="pointer-events-none absolute inset-x-0 z-[5] border-t-2 border-ember"
                  style={{ top: `calc(${now.getHours() * 60 + now.getMinutes()} * 100% / 1440)` }}
                >
                  <span className="absolute -top-[5px] -left-1 size-2 rounded-full bg-ember" />
                  <span className="sr-only">Now, {clockTime(now, clock)}</span>
                </span>
              )}
            </div>
          );
        })}
      </div>
      <span className="sr-only">{dayTitle(first)}</span>
    </div>
  );
}

/** Seven days to switch between with a thumb. A dot says that something is on. */
export function DayStrip({
  days,
  selected,
  events,
  onPick,
}: {
  days: Date[];
  selected: Date;
  events: Happening[];
  onPick: (day: Date) => void;
}) {
  return (
    <div className="grid grid-cols-7 border-b px-1 pb-1.5">
      {days.map((day) => {
        const here = dayKey(day) === dayKey(selected);
        return (
          <button
            key={dayKey(day)}
            type="button"
            aria-pressed={here}
            aria-label={dayTitle(day)}
            className={clsx(
              "grid min-h-[3.25rem] place-items-center content-center gap-0.5 rounded-lg",
              here ? "field" : "text-soft",
            )}
            onClick={() => onPick(day)}
          >
            <span className="text-xs">{format(day, "EEEEE")}</span>
            <span
              className={clsx(
                "text-lg leading-none font-semibold",
                isToday(day) ? "text-ember" : "text-ink",
              )}
            >
              {format(day, "d")}
            </span>
            <span
              className={clsx(
                "size-1 rounded-full",
                events.some((e) => onDay(e, day)) ? "bg-current" : "bg-transparent",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}

/** A small month to jump around in. */
export function Month({
  days,
  month,
  shown,
  events,
  onPick,
}: {
  days: Date[];
  month: Date;
  shown: Date[];
  events: Happening[];
  onPick: (day: Date) => void;
}) {
  const visible = new Set(shown.map(dayKey));
  return (
    <div className="grid grid-cols-7 text-center">
      {days.slice(0, 7).map((day) => (
        <span key={day.getDay()} className="pb-1 text-xs text-soft">
          {format(day, "EEEEE")}
        </span>
      ))}
      {days.map((day) => {
        const outside = day.getMonth() !== month.getMonth();
        return (
          <button
            key={dayKey(day)}
            type="button"
            aria-label={dayTitle(day)}
            aria-pressed={visible.has(dayKey(day))}
            className={clsx(
              "relative grid h-8 place-items-center rounded-sm hover:bg-hover pointer-coarse:h-11",
              visible.has(dayKey(day)) && "bg-hover",
              outside && "text-soft opacity-60",
              isToday(day) && "font-bold text-ember",
            )}
            onClick={() => onPick(day)}
          >
            {format(day, "d")}
            {events.some((e) => !e.free && onDay(e, day)) && (
              <span className="absolute bottom-1 size-1 rounded-full bg-current" />
            )}
          </button>
        );
      })}
    </div>
  );
}
