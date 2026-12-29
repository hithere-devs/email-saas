import { CalendarBlank } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { differenceInMinutes, isToday, isTomorrow } from "date-fns";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useCalendarOn, useCalendarSettings } from "./hooks";
import { clockTime, fullDay } from "./lib";

/** One line on top of Today: what is next, and whether an invitation waits. */
export function NextEvent() {
  const on = useCalendarOn();
  const settings = useCalendarSettings();
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.calendar.next.queryOptions(undefined, {
      enabled: on && Boolean(settings?.inToday),
      refetchInterval: 60_000,
    }),
  );
  if (!on || !settings?.inToday || !data) return null;
  const { next, more, waiting, first } = data;
  if (!next && !waiting) return null;
  const now = new Date();
  const when =
    next &&
    (next.start <= now
      ? `now, until ${clockTime(next.end, settings.clock)}`
      : isToday(next.start)
        ? differenceInMinutes(next.start, now) < 60
          ? `in ${Math.max(1, differenceInMinutes(next.start, now))} min`
          : `at ${clockTime(next.start, settings.clock)}`
        : `${isTomorrow(next.start) ? "tomorrow" : fullDay(next.start).split(" ")[0]} at ${clockTime(next.start, settings.clock)}`);
  return (
    <div className="mb-1 flex flex-wrap wide:mb-5 items-center gap-x-4 gap-y-1">
      {next && (
        <button
          type="button"
          className="-mx-2 flex min-h-9 max-w-full min-w-0 items-center gap-2 rounded-md px-2 text-left hover:bg-hover pointer-coarse:min-h-11"
          onClick={() => go("calendar", next.key)}
        >
          <CalendarBlank size={16} className="shrink-0 text-soft" aria-hidden="true" />
          <span className="min-w-0 truncate">
            <span className="font-semibold">{next.title}</span>{" "}
            <span className="text-soft">{when}</span>
          </span>
          {more > 0 && <span className="shrink-0 text-soft">and {more} more today</span>}
        </button>
      )}
      {waiting > 0 && (
        <button
          type="button"
          className="link pointer-coarse:min-h-11"
          onClick={() =>
            waiting === 1 && first?.threadId ? go("today", first.threadId) : go("calendar")
          }
        >
          {waiting === 1 ? "1 invitation waits for you" : `${waiting} invitations wait for you`}
        </button>
      )}
    </div>
  );
}
