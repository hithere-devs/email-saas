import { Menu } from "@base-ui/react/menu";
import {
  CalendarBlank,
  CaretDown,
  type Icon,
  MagnifyingGlass,
  Robot,
  UsersThree,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef } from "react";
import { folders, go, headOf, lanes, type Place, places, quietFolders } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { Mark } from "../logo";
import { isMail, useBarPlace } from "./bar";
import { rowKey, useDesk, type View } from "./desk";
import { Dot, Switcher } from "./mailbox";
import { signOut } from "./settings";
import type { User } from "./workspace";

/** Today's mail, refreshed often while autopilot is still reading. */
export function useToday() {
  const trpc = useTRPC();
  const { scope } = useDesk();
  return useQuery(
    trpc.today.queryOptions(scope, {
      refetchInterval: (query) => (query.state.data?.preparing ? 4000 : 30_000),
    }),
  );
}

/** How many decisions are left, without the ones dealt with a moment ago. */
export function useTodayLeft() {
  const { handled, leaving } = useDesk();
  const { data } = useToday();
  if (!data) return 0;
  return [...data.decisions, ...data.followUps].filter(
    (card) => !handled.has(rowKey(card)) && !leaving.has(card.id),
  ).length;
}

/** The smaller places. Ones that are empty most of the time only show up when they are not. */
function useFolders() {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const { data } = useQuery(trpc.folders.queryOptions(scope, { refetchInterval: 30_000 }));
  const features = useFeatures();
  const count = (id: Place) =>
    id === "drafts" || id === "snoozed" || id === "spam" ? data?.[id] : undefined;
  return [
    ...(features?.screener.on && data?.held
      ? [{ id: "screener" as Place, name: "New senders", count: data.held }]
      : []),
    ...folders.map(({ id, name }) => ({ id: id as Place, name: name as string, count: count(id) })),
  ];
}

const besides = [
  { id: "calendar", name: "Calendar", icon: CalendarBlank },
  { id: "people", name: "People", icon: UsersThree },
] as const;

export function Header({
  place,
  reading,
  account,
}: {
  place: Place;
  /** A conversation is open. */
  reading: boolean;
  /** On a phone the way to the account is up here. */
  account: React.ReactNode;
}) {
  const trpc = useTRPC();
  const { clear, scope, boxes, open } = useDesk();
  const counts = useQuery(trpc.counts.queryOptions(scope, { refetchInterval: 30_000 })).data;
  const left = useTodayLeft();
  const autopilot = useQuery(
    trpc.autopilot.queryOptions(scope, {
      refetchInterval: (query) => (query.state.data?.preparing ? 4000 : 30_000),
    }),
  ).data;
  const features = useFeatures();
  const inFolders = useFolders();
  const head = headOf(place);
  const folder = inFolders.find((f) => f.id === head) ?? folders.find((f) => f.id === head);
  const agent = autopilot?.preparing
    ? `Agent, reading ${autopilot.preparing}`
    : autopilot && !autopilot.model
      ? "Agent needs a model"
      : "Agent";
  return (
    <header
      className={clsx(
        "relative z-20 flex min-h-14 min-w-0 items-center gap-1 pr-2 pl-4 max-wide:flex-wrap wide:pr-5 wide:pl-7",
        // On a phone an open conversation has the whole screen, with its own way back.
        reading && "max-wide:hidden",
        clear && "field bg-transparent!",
      )}
    >
      <button
        type="button"
        aria-label="Go to Today"
        className={clsx("shrink-0 rounded-sm", boxes.length > 1 ? "mr-1" : "mr-3 wide:mr-5")}
        onClick={() => go("today")}
      >
        <Mark />
      </button>
      <Switcher />
      <p className="flare min-w-0 truncate pl-1.5 text-xl wide:hidden">
        {isMail(place)
          ? "Mail"
          : head === "tasks"
            ? "Agent"
            : places.find((p) => p.id === place)?.name}
      </p>
      <span className="ml-auto flex items-center gap-1 wide:hidden">
        <button
          type="button"
          className="btn-icon"
          aria-label="Search"
          onClick={() => open({ kind: "search" })}
        >
          <MagnifyingGlass size={21} />
        </button>
        {account}
      </span>
      <nav
        aria-label="Mail"
        className={clsx(
          "relative flex min-w-0 items-center gap-0.5 max-wide:-mx-1.5 max-wide:w-[calc(100%+0.75rem)] max-wide:pb-2",
          // Elsewhere on a phone the bar at the bottom is enough.
          !isMail(place) && "max-wide:hidden",
        )}
      >
        {/* When it gets tight, the lanes scroll and the folders stay in reach. */}
        <span className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-md [scrollbar-width:none]">
          <span className="contents max-wide:hidden">
            <Tab place="today" active={place === "today"} count={left}>
              Today
            </Tab>
          </span>
          {lanes.map((lane) => (
            <Tab
              key={lane.id}
              place={lane.id}
              active={head === lane.id}
              count={counts?.[lane.id].total}
              unread={counts?.[lane.id].unread}
            >
              {lane.name}
            </Tab>
          ))}
        </span>
        <Menu.Root>
          <Menu.Trigger
            className={clsx(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 max-wide:h-10 max-wide:px-3",
              folder
                ? "field font-semibold in-[.field]:bg-hover"
                : "text-soft hover:bg-hover hover:text-ink",
            )}
          >
            {folder?.name ?? "Folders"} <CaretDown size={11} weight="bold" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={6} align="start" collisionPadding={8} className="z-50">
              <Menu.Popup className="popup min-w-48">
                {inFolders
                  .filter(
                    (f) => f.count !== 0 || !(quietFolders as readonly string[]).includes(f.id),
                  )
                  .map((f) => (
                    <Menu.Item key={f.id} className="popup-item" onClick={() => go(f.id)}>
                      <span className="flex-1">{f.name}</span>
                      {Boolean(f.count) && <span className="text-sm text-soft">{f.count}</span>}
                    </Menu.Item>
                  ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </nav>
      <nav aria-label="Also here" className="ml-auto flex shrink-0 gap-0.5 max-wide:hidden">
        {besides
          .filter(({ id }) => features?.[id].on)
          .map(({ id, name, icon: PlaceIcon }) => (
            <Beside key={id} place={id} name={name} icon={PlaceIcon} on={place === id} />
          ))}
        <Beside place="tasks" name={agent} icon={Robot} on={head === "tasks"} />
      </nav>
    </header>
  );
}

/** A place beside the mail. Where there is no room for the word, its picture stays. */
function Beside({
  place,
  name,
  icon: PlaceIcon,
  on,
}: {
  place: Place;
  name: string;
  icon: Icon;
  on: boolean;
}) {
  return (
    <button
      type="button"
      title={name}
      aria-current={on ? "page" : undefined}
      className={clsx(
        "flex h-8 items-center gap-1.5 rounded-md px-2.5 max-roomy:px-2",
        on ? "field font-semibold in-[.field]:bg-hover" : "text-soft hover:bg-hover hover:text-ink",
      )}
      onClick={() => go(place)}
    >
      <PlaceIcon size={18} className="roomy:hidden" aria-hidden="true" />
      <span className="max-roomy:sr-only">{name}</span>
    </button>
  );
}

function Tab({
  place,
  active,
  count,
  unread,
  children,
}: {
  place: Place;
  active: boolean;
  count?: number;
  unread?: number;
  children: string;
}) {
  const tab = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the width changes with the number
  useEffect(() => {
    if (active) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // A number that comes in later makes the tabs wider.
  }, [active, count]);
  return (
    <button
      ref={tab}
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={() => go(place)}
      className={clsx(
        "flex h-8 shrink-0 items-baseline gap-1.5 rounded-md px-2.5 leading-8 max-wide:h-10 max-wide:px-3 max-wide:leading-10",
        active
          ? "field font-semibold in-[.field]:bg-hover"
          : "text-soft hover:bg-hover hover:text-ink",
      )}
    >
      {children}
      {Boolean(count) && (
        <span className={clsx("text-sm", unread ? "font-semibold text-ink" : "font-normal")}>
          {count}
          {Boolean(unread) && <span className="sr-only"> conversations, {unread} unread</span>}
        </span>
      )}
    </button>
  );
}

export function AccountMenu({ user, onOpen }: { user: User; onOpen: (view: View) => void }) {
  const { receiveSample, boxes } = useDesk();
  const name = user.isGuest ? (boxes[0]?.name ?? "You") : user.name || user.email;
  const features = useFeatures();
  const inBar = useBarPlace();
  return (
    <Menu.Root>
      <Menu.Trigger
        className="grid size-8 shrink-0 place-items-center rounded-md bg-ink text-sm font-semibold text-page"
        aria-label="Account menu"
      >
        {name.charAt(0).toUpperCase()}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" className="z-50">
          <Menu.Popup className="popup">
            <div className="px-2.5 pt-1.5 pb-2">
              <p className="font-semibold">{name}</p>
              {user.isGuest ? (
                <p className="text-sm text-soft">Sample inbox, deleted after a day</p>
              ) : boxes.length > 1 ? (
                boxes.map((box) => (
                  <p key={box.id} className="mt-0.5 flex items-center gap-2 text-sm text-soft">
                    <Dot box={box} /> {box.address}
                  </p>
                ))
              ) : (
                <p className="text-sm text-soft">{boxes[0]?.address}</p>
              )}
            </div>
            {besides
              .filter(({ id }) => features?.[id].on && id !== inBar)
              .map(({ id, name }) => (
                <Menu.Item key={id} className="popup-item wide:hidden" onClick={() => go(id)}>
                  {name}
                </Menu.Item>
              ))}
            {boxes.some((box) => box.provider === "sample") && (
              <Menu.Item className="popup-item" onClick={receiveSample}>
                Receive a sample email
              </Menu.Item>
            )}
            <Menu.Item className="popup-item" onClick={() => go("settings", "mailboxes")}>
              Add another mailbox
            </Menu.Item>
            <Menu.Item className="popup-item" onClick={() => go("settings")}>
              Settings
            </Menu.Item>
            <Menu.Item
              className="popup-item max-wide:hidden"
              onClick={() => onOpen({ kind: "shortcuts" })}
            >
              Keyboard shortcuts
            </Menu.Item>
            <Menu.Separator className="my-1 border-t" />
            <Menu.Item className="popup-item" onClick={signOut}>
              Sign out
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
