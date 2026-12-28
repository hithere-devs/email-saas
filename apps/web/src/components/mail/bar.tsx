import {
  ArrowBendUpRight,
  CalendarBlank,
  CaretRight,
  CheckSquareOffset,
  DotsThreeOutline,
  EnvelopeSimple,
  FileDashed,
  type Icon,
  MagnifyingGlass,
  PaperPlaneTilt,
  PencilSimple,
  SunHorizon,
  UsersFour,
  UsersThree,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import {
  folders,
  go,
  isFeaturePlace,
  isLane,
  type LaneId,
  lanes,
  type Place,
  places,
} from "@/lib/routes";
import { type Features, useTRPC } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { useDesk } from "./desk";
import { useTodayLeft } from "./header";
import { Dot } from "./mailbox";
import { Panel } from "./panel";
import { signOut } from "./settings";
import type { User } from "./workspace";

type Slot = Features["phone"]["settings"]["barPlace"];
const slots: Record<Slot, { name: string; icon: Icon }> = {
  tasks: { name: "Tasks", icon: CheckSquareOffset },
  calendar: { name: "Calendar", icon: CalendarBlank },
  followups: { name: "Follow-ups", icon: ArrowBendUpRight },
  people: { name: "People", icon: UsersThree },
  team: { name: "Shared", icon: UsersFour },
  sent: { name: "Sent", icon: PaperPlaneTilt },
  drafts: { name: "Drafts", icon: FileDashed },
  search: { name: "Search", icon: MagnifyingGlass },
};

let lastLane: LaneId = "reply";
export const isMail = (place: Place) => isLane(place) || folders.some((f) => f.id === place);

/** What the free place shows. A feature that was turned off again leaves Tasks there. */
function useSlot(): Slot {
  const features = useFeatures();
  const { on, settings } = features?.phone ?? {};
  const wanted = on && settings ? settings.barPlace : "tasks";
  const gone = places.some((p) => p.id === wanted && isFeaturePlace(p.id) && !features?.[p.id].on);
  return gone ? "tasks" : wanted;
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
  const slot = useSlot();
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
        count={slot === "tasks" ? tasks.count : undefined}
        loud={slot === "tasks" && tasks.asks}
        onClick={() => (slot === "search" ? open({ kind: "search" }) : go(slot))}
      />
      <Item
        name="More"
        icon={DotsThreeOutline}
        on={!inMail && place !== "today" && place !== slot}
        count={slot === "tasks" ? undefined : tasks.count}
        loud={slot !== "tasks" && tasks.asks}
        onClick={() => open({ kind: "more" })}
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

/** Everything that has no place in the bar. */
export function More({ user, place }: { user: User; place: Place }) {
  const { boxes, close, open, receiveSample } = useDesk();
  const features = useFeatures();
  const trpc = useTRPC();
  const { scope } = useDesk();
  const { data: counts } = useQuery(trpc.counts.queryOptions(scope));
  const to = (id: Place) => () => {
    close();
    go(id);
  };
  const extra = places.filter((p) => isFeaturePlace(p.id) && features?.[p.id].on);
  const line = (key: string, name: React.ReactNode, onClick: () => void, end?: React.ReactNode) => (
    <li key={key}>
      <button
        type="button"
        aria-current={key === place ? "page" : undefined}
        className={clsx(
          "flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-lg active:bg-hover",
          key === place && "font-semibold",
        )}
        onClick={onClick}
      >
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {end ?? <CaretRight size={14} className="text-soft" aria-hidden="true" />}
      </button>
    </li>
  );
  const group = (name: string, rows: React.ReactNode) => (
    <section aria-label={name} className="mb-6">
      <h3 className="mb-1 px-3 text-sm text-soft">{name}</h3>
      <ul className="-mx-0">{rows}</ul>
    </section>
  );
  return (
    <Panel title="More">
      <div className="-mx-3">
        {extra.length > 0 &&
          group(
            "Features",
            extra.map((p) => line(p.id, p.name, to(p.id))),
          )}
        {group(
          "Mail",
          [...lanes, ...folders].map((f) =>
            line(
              f.id,
              f.name,
              to(f.id),
              isLane(f.id) && counts?.[f.id].total ? (
                <span className="text-soft">{counts[f.id].total}</span>
              ) : undefined,
            ),
          ),
        )}
        {group(
          "The app",
          <>
            {line("tasks", "Tasks", to("tasks"))}
            {line("autopilot", "Autopilot and rules", to("autopilot"))}
            {line("search", "Search", () => open({ kind: "search" }))}
            {line("aside", "Kept aside", () => open({ kind: "aside" }))}
            {line("settings", "Settings", to("settings"))}
            {boxes.some((box) => box.provider === "sample") &&
              line("sample", "Receive a sample email", () => {
                close();
                receiveSample();
              })}
          </>,
        )}
        {group(
          user.isGuest ? "Sample inbox, deleted after a day" : "Signed in",
          <>
            {boxes.map((box) =>
              line(
                box.id,
                <span className="flex items-center gap-2.5">
                  <Dot box={box} />
                  <span className="truncate">{box.address}</span>
                </span>,
                () => {
                  close();
                  go("settings", box.id);
                },
              ),
            )}
            {line("sign-out", "Sign out", signOut, <span />)}
          </>,
        )}
      </div>
    </Panel>
  );
}
