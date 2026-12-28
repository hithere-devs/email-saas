import { Menu } from "@base-ui/react/menu";
import { CaretDown, MagnifyingGlass } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef } from "react";
import { folders, go, isFeaturePlace, lanes, type Place, places } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { Mark } from "../logo";
import { isMail } from "./bar";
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

export function Header({
  place,
  reading,
}: {
  place: Place /** A conversation is open. */;
  reading: boolean;
}) {
  const trpc = useTRPC();
  const { clear, scope, boxes, only, open } = useDesk();
  const counts = useQuery(trpc.counts.queryOptions(scope, { refetchInterval: 30_000 })).data;
  const left = useTodayLeft();
  const autopilot = useQuery(
    trpc.autopilot.queryOptions(scope, {
      refetchInterval: (query) => (query.state.data?.preparing ? 4000 : 30_000),
    }),
  ).data;
  const features = useFeatures();
  const extra = places.filter((p) => isFeaturePlace(p.id) && features?.[p.id].on);
  const folder = [...folders, ...extra].find((f) => f.id === place);
  // These have a place of their own only when there is room for it.
  const beyond = place === "tasks" ? "Tasks" : place === "autopilot" ? "Autopilot" : null;
  const shown = only ? [only] : boxes.filter((box) => box.inCombined);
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
        {isMail(place) ? "Mail" : places.find((p) => p.id === place)?.name}
      </p>
      <button
        type="button"
        className="btn-icon ml-auto wide:hidden"
        aria-label="Search"
        onClick={() => open({ kind: "search" })}
      >
        <MagnifyingGlass size={21} />
      </button>
      <nav
        aria-label="Mail"
        className={clsx(
          "relative flex min-w-0 items-center gap-0.5 max-wide:-mx-1.5 max-wide:w-[calc(100%+0.75rem)] max-wide:overflow-x-auto max-wide:pb-2 max-wide:[scrollbar-width:none]",
          // Elsewhere on a phone the bar at the bottom is enough.
          !isMail(place) && "max-wide:hidden",
        )}
      >
        <span className="contents max-wide:hidden">
          <Tab place="today" active={place === "today"} count={left}>
            Today
          </Tab>
        </span>
        {lanes.map((lane) => (
          <Tab
            key={lane.id}
            place={lane.id}
            active={place === lane.id}
            count={counts?.[lane.id].total}
            unread={counts?.[lane.id].unread}
          >
            {lane.name}
          </Tab>
        ))}
        <Menu.Root>
          <Menu.Trigger
            className={clsx(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 max-wide:h-10 max-wide:px-3",
              folder ? "bg-field font-semibold" : "text-soft hover:bg-hover hover:text-ink",
              !folder && beyond && "max-roomy:bg-field max-roomy:font-semibold max-roomy:text-ink",
            )}
          >
            {folder?.name ?? (
              <>
                <span className={clsx(beyond && "max-roomy:hidden")}>More</span>
                {beyond && <span className="roomy:hidden">{beyond}</span>}
              </>
            )}{" "}
            <CaretDown size={11} weight="bold" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={6} align="start" className="z-50">
              <Menu.Popup className="popup">
                {folders.map((f) => (
                  <Menu.Item key={f.id} className="popup-item" onClick={() => go(f.id)}>
                    {f.name}
                  </Menu.Item>
                ))}
                {extra.length > 0 && <Menu.Separator className="my-1 border-t" />}
                {extra.map((p) => (
                  <Menu.Item key={p.id} className="popup-item" onClick={() => go(p.id)}>
                    {p.name}
                  </Menu.Item>
                ))}
                <Menu.Separator className="my-1 border-t roomy:hidden" />
                <Menu.Item className="popup-item roomy:hidden" onClick={() => go("tasks")}>
                  Tasks
                </Menu.Item>
                <Menu.Item className="popup-item roomy:hidden" onClick={() => go("autopilot")}>
                  Autopilot
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </nav>
      <button
        type="button"
        aria-current={place === "tasks" ? "page" : undefined}
        onClick={() => go("tasks")}
        className={clsx(
          "ml-auto h-8 shrink-0 rounded-md px-2.5 max-roomy:hidden",
          place === "tasks" ? "bg-field font-semibold" : "text-soft hover:bg-hover hover:text-ink",
        )}
      >
        Tasks
      </button>
      <button
        type="button"
        aria-current={place === "autopilot" ? "page" : undefined}
        onClick={() => go("autopilot")}
        className={clsx(
          "h-8 shrink-0 rounded-md px-2.5 max-roomy:hidden",
          place === "autopilot"
            ? "bg-field font-semibold"
            : "text-soft hover:bg-hover hover:text-ink",
        )}
      >
        {!autopilot
          ? "Autopilot"
          : !autopilot.model
            ? "Autopilot needs a model"
            : autopilot.preparing
              ? `Autopilot reading ${autopilot.preparing}`
              : shown.every((box) => box.autopilotOn)
                ? "Autopilot on"
                : shown.some((box) => box.autopilotOn)
                  ? "Autopilot partly on"
                  : "Autopilot off"}
      </button>
    </header>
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
  useEffect(() => {
    if (active) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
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
            <Menu.Item className="popup-item" onClick={() => onOpen({ kind: "shortcuts" })}>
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
