import { AirplaneTakeoff, Handshake, UserPlus } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { addDays, format, isSameDay, parseISO, startOfDay } from "date-fns";
import { plural } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { useDesk } from "./desk";

const line =
  "-mx-2 flex min-h-9 max-w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover pointer-coarse:min-h-11";

/** Short lines on top of Today: you are away, someone new waits, something you promised is due. */
export function TodayNotes() {
  const away = useAway();
  const waiting = useNewSenders();
  const due = useDue();
  if (!away && !waiting && !due) return null;
  return (
    <div className="mb-1 flex flex-wrap wide:mb-5 items-center gap-x-5">
      {away}
      {waiting}
      {due}
    </div>
  );
}

function useAway() {
  const trpc = useTRPC();
  const { feature, turn } = useFeature("away");
  const { data } = useQuery(
    trpc.away.status.queryOptions(undefined, { enabled: Boolean(feature?.on) }),
  );
  if (!feature?.on || data?.state !== "now") return null;
  const { until } = feature.settings;
  return (
    <span className="flex min-h-9 items-center gap-2">
      <AirplaneTakeoff size={17} className="shrink-0 text-soft" aria-hidden="true" />
      <span>
        <span className="font-semibold">People hear that you are away</span>
        {until && <span className="text-soft"> until {format(parseISO(until), "d MMMM")}</span>}
      </span>
      <button type="button" className="link" onClick={() => turn(false)}>
        I'm back
      </button>
    </span>
  );
}

function useNewSenders() {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const { feature } = useFeature("screener");
  const on = Boolean(feature?.on && feature.settings.onToday);
  const { data } = useQuery(trpc.folders.queryOptions(scope, { enabled: on }));
  if (!on || !data?.held) return null;
  return (
    <button type="button" className={line} onClick={() => go("screener")}>
      <UserPlus size={17} className="shrink-0 text-soft" aria-hidden="true" />
      <span className="font-semibold">
        {plural(data.held, "email")} from {data.held === 1 ? "someone" : "people"} new
      </span>
    </button>
  );
}

function useDue() {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const { feature } = useFeature("promises");
  const on = Boolean(feature?.on && feature.settings.onToday);
  const { data } = useQuery(trpc.promises.list.queryOptions(scope, { enabled: on }));
  if (!on || !feature) return null;
  const last = addDays(startOfDay(new Date()), feature.settings.before + 1);
  const due = data?.filter((p) => p.state === "open" && p.mine && p.dueAt && p.dueAt < last) ?? [];
  const [first] = due;
  if (!first?.dueAt) return null;
  const when = isSameDay(first.dueAt, new Date())
    ? "today"
    : first.dueAt < new Date()
      ? "late"
      : format(first.dueAt, "EEEE");
  return (
    <button type="button" className={line} onClick={() => go("promises")}>
      <Handshake size={17} className="shrink-0 text-soft" aria-hidden="true" />
      <span className="min-w-0 truncate">
        <span className="font-semibold">You promised: {first.what}</span>{" "}
        <span className="text-soft">
          to {first.name || first.address}, {when}
          {due.length > 1 && `, and ${due.length - 1} more`}
        </span>
      </span>
    </button>
  );
}
