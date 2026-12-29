import {
  ArrowBendUpRight,
  CalendarBlank,
  EnvelopeSimple,
  FileDashed,
  Handshake,
  type Icon,
  MagnifyingGlass,
  PaperPlaneTilt,
  PencilSimple,
  Robot,
  SunHorizon,
  UsersFour,
  UsersThree,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { folders, go, headOf, isFeaturePlace, isLane, type LaneId, type Place } from "@/lib/routes";
import { type Features, useTRPC } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { useDesk } from "./desk";
import { useTodayLeft } from "./header";

type Slot = Exclude<Features["phone"]["settings"]["barPlace"], "auto">;
const slots: Record<Slot, { name: string; icon: Icon }> = {
  calendar: { name: "Calendar", icon: CalendarBlank },
  followups: { name: "Follow-ups", icon: ArrowBendUpRight },
  promises: { name: "Promises", icon: Handshake },
  people: { name: "People", icon: UsersThree },
  team: { name: "Shared", icon: UsersFour },
  sent: { name: "Sent", icon: PaperPlaneTilt },
  drafts: { name: "Drafts", icon: FileDashed },
  search: { name: "Search", icon: MagnifyingGlass },
};

let lastLane: LaneId = "reply";
/** Conversations and everything that shares a place with them in the menu. */
export const isMail = (place: Place) => {
  const head = headOf(place);
  return isLane(head) || folders.some((f) => f.id === head) || place === "screener";
};

/** What the free place shows: the choice of the person, or the first of these that is in use. */
export function useBarPlace(): Slot {
  const features = useFeatures();
  const isOn = (id: Slot) => id === "search" || !isFeaturePlace(id) || Boolean(features?.[id].on);
  const { on, settings } = features?.phone ?? {};
  const wanted = on && settings ? settings.barPlace : "auto";
  if (wanted !== "auto" && isOn(wanted)) return wanted;
  return (["calendar", "people", "search"] as const).find(isOn) ?? "search";
}

/** On a phone, the way around is under your thumb. */
export function BottomBar({
  place,
  tasks,
  onWrite,
}: {
  place: Place;
  /** How many tasks want something, and whether it is a question. */
  tasks: { count: number; asks: boolean };
  onWrite: () => void;
}) {
  const trpc = useTRPC();
  const { scope, open } = useDesk();
  const { data: counts } = useQuery(trpc.counts.queryOptions(scope));
  const left = useTodayLeft();
  const slot = useBarPlace();
  if (isLane(place)) lastLane = place;
  const extra = slots[slot];
  const inMail = isMail(place) && place !== slot;
  return (
    <nav
      aria-label="Main"
      className="grid h-15 shrink-0 grid-cols-5 items-stretch px-1.5 wide:hidden"
    >
      <Item
        name="Today"
        icon={SunHorizon}
        on={place === "today"}
        count={left}
        onClick={() => go("today")}
      />
      <Item
        name="Mail"
        icon={EnvelopeSimple}
        on={inMail}
        count={counts?.reply.unread}
        onClick={() => go(inMail && !isLane(place) ? "reply" : lastLane)}
      />
      <button
        type="button"
        aria-label="Write a message"
        className="m-auto grid h-11 w-14 place-items-center rounded-lg bg-hover text-ink active:translate-y-px"
        onClick={onWrite}
      >
        <PencilSimple size={22} weight="bold" aria-hidden="true" />
      </button>
      <Item
        name={extra.name}
        icon={extra.icon}
        on={place === slot}
        onClick={() => (slot === "search" ? open({ kind: "search" }) : go(slot))}
      />
      <Item
        name="Agent"
        icon={Robot}
        on={headOf(place) === "tasks"}
        count={tasks.count}
        loud={tasks.asks}
        onClick={() => go("tasks")}
      />
    </nav>
  );
}

function Item({
  name,
  icon: ItemIcon,
  on,
  count,
  loud,
  onClick,
}: {
  name: string;
  icon: Icon;
  on: boolean;
  count?: number;
  loud?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={on ? "page" : undefined}
      className={clsx(
        "flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg",
        on ? "font-semibold text-ink" : "text-soft",
      )}
      onClick={onClick}
    >
      <span className="relative">
        <ItemIcon size={23} weight={on ? "fill" : "regular"} aria-hidden="true" />
        {Boolean(count) && (
          <span
            className={clsx(
              "absolute -top-1 left-[60%] min-w-4 rounded-sm px-1 text-center text-[0.6875rem] leading-4 font-bold",
              loud ? "bg-ember text-page" : "bg-ink text-field",
            )}
          >
            {(count ?? 0) > 99 ? "99+" : count}
          </span>
        )}
      </span>
      <span className="max-w-full truncate text-xs">{name}</span>
    </button>
  );
}
