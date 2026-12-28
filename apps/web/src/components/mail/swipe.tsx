import { Check, Clock, EnvelopeSimple, type Icon, Star, Trash } from "@phosphor-icons/react";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { dayAndTime } from "@/lib/format";
import { snoozeChoices } from "@/lib/snooze";
import type { Features, ThreadRow } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import type { Patch } from "@/lib/use-thread-actions";

export type SwipeAction = Features["phone"]["settings"]["swipeRight"];
type Act = { icon: Icon; name: string; patch: Patch; message: string; stays?: boolean };

/** What a swipe does to this conversation, or nothing when it makes no sense there. */
function meaning(
  action: SwipeAction,
  row: Pick<ThreadRow, "status" | "starred" | "unread">,
): Act | null {
  switch (action) {
    case "done":
      return row.status === "done"
        ? {
            icon: EnvelopeSimple,
            name: "Move back",
            patch: { status: "inbox" },
            message: "Moved back to your lanes",
          }
        : { icon: Check, name: "Done", patch: { status: "done" }, message: "Marked done" };
    case "snooze": {
      if (row.status !== "inbox") return null;
      const until = snoozeChoices().find((c) => c.name === "Tomorrow")?.until;
      return until
        ? {
            icon: Clock,
            name: "Tomorrow",
            patch: { snoozedUntil: until },
            message: `Snoozed until ${dayAndTime(until)}`,
          }
        : null;
    }
    case "trash":
      return row.status === "trash"
        ? null
        : { icon: Trash, name: "Trash", patch: { status: "trash" }, message: "Moved to trash" };
    case "star":
      return {
        icon: Star,
        name: row.starred ? "Remove star" : "Star",
        patch: { starred: !row.starred },
        message: row.starred ? "Star removed" : "Starred",
        stays: true,
      };
    case "unread":
      return {
        icon: EnvelopeSimple,
        name: row.unread ? "Mark read" : "Mark unread",
        patch: { unread: !row.unread },
        message: row.unread ? "Marked read" : "Marked unread",
        stays: true,
      };
    default:
      return null;
  }
}

/** Pulling a row sideways on a phone does what the person chose for that direction. */
export function Swipeable({
  row,
  onAct,
  children,
  ...rest
}: {
  row: Pick<ThreadRow, "status" | "starred" | "unread">;
  onAct: (patch: Patch, message: string) => void;
  children: React.ReactNode;
} & Omit<React.ComponentProps<"li">, "onDrag">) {
  const phone = useFeatures()?.phone;
  const on = Boolean(phone?.on);
  const right = on && phone ? meaning(phone.settings.swipeRight, row) : null;
  const left = on && phone ? meaning(phone.settings.swipeLeft, row) : null;
  const line = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(0);
  const [held, setHeld] = useState(false);
  const now = useRef({ right, left, onAct });
  now.current = { right, left, onAct };
  const any = Boolean(right || left);

  useEffect(() => {
    const element = line.current;
    if (!element || !any) return;
    let start: { x: number; y: number } | null = null;
    let sideways = false;
    let moved = 0;
    const show = (by: number) => {
      moved = by;
      setX(by);
    };
    const down = (event: TouchEvent) => {
      const [touch] = event.touches;
      // The very edges belong to the phone itself, for going back.
      const edge = touch && (touch.clientX < 24 || touch.clientX > window.innerWidth - 24);
      start =
        touch && !edge && event.touches.length === 1
          ? { x: touch.clientX, y: touch.clientY }
          : null;
      sideways = false;
    };
    const move = (event: TouchEvent) => {
      const [touch] = event.touches;
      if (!start || !touch) return;
      const by = touch.clientX - start.x;
      const down = Math.abs(touch.clientY - start.y);
      if (!sideways) {
        if (down > 10 && down > Math.abs(by)) start = null;
        if (Math.abs(by) < 12 || !start) return;
        sideways = true;
        setHeld(true);
      }
      // Held by the finger, so the list must not scroll too.
      event.preventDefault();
      const allowed = by > 0 ? now.current.right : now.current.left;
      show(allowed ? by : by / 8);
    };
    const up = () => {
      if (!sideways) return;
      setHeld(false);
      sideways = false;
      start = null;
      const act = moved > 0 ? now.current.right : now.current.left;
      const far = Math.abs(moved) > Math.min(120, element.offsetWidth * 0.32);
      if (!act || !far) return show(0);
      if (act.stays) show(0);
      else show(Math.sign(moved) * element.offsetWidth);
      navigator.vibrate?.(8);
      setTimeout(
        () => {
          now.current.onAct(act.patch, act.message);
          // It comes back when the change is undone or could not be saved.
          setTimeout(() => show(0), 600);
        },
        act.stays ? 0 : 160,
      );
    };
    // A pull that ends on the row must not also open it.
    const click = (event: MouseEvent) => {
      if (!moved) return;
      event.preventDefault();
      event.stopPropagation();
    };
    element.addEventListener("touchstart", down, { passive: true });
    element.addEventListener("touchmove", move, { passive: false });
    element.addEventListener("touchend", up);
    element.addEventListener("touchcancel", up);
    element.addEventListener("click", click, true);
    return () => {
      element.removeEventListener("touchstart", down);
      element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", up);
      element.removeEventListener("touchcancel", up);
      element.removeEventListener("click", click, true);
    };
  }, [any]);

  const shown = x > 0 ? right : x < 0 ? left : null;
  const far = Math.abs(x) > 100;
  return (
    <li {...rest} className={clsx(rest.className, any && "max-wide:overflow-x-clip")}>
      {shown && (
        <span
          aria-hidden="true"
          className={clsx(
            "absolute inset-y-0 flex items-center gap-2 px-5 font-semibold",
            x > 0 ? "left-0" : "right-0 flex-row-reverse",
            far ? "text-ink" : "text-soft",
          )}
        >
          <shown.icon size={20} weight={far ? "fill" : "regular"} />
          {Math.abs(x) > 64 && shown.name}
        </span>
      )}
      <div
        ref={line}
        className="col-span-full grid grid-cols-subgrid items-start bg-inherit"
        style={
          x
            ? {
                transform: `translateX(${x}px)`,
                transition: held ? "none" : "transform 160ms var(--ease-out)",
                background: "var(--page)",
                position: "relative",
              }
            : undefined
        }
      >
        {children}
      </div>
    </li>
  );
}
