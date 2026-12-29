import { X } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { noticeDay, personName, shortTime } from "@/lib/format";
import { go } from "@/lib/routes";
import { type Notice, useTRPC } from "@/lib/trpc";
import { dropUndo, pushUndo } from "@/lib/undo";
import { FollowUpsWaiting } from "../features/followups/line";
import { Act } from "./answer";
import { useDesk } from "./desk";
import { useToday } from "./header";
import { MailboxTag } from "./mailbox";
import { Panel } from "./panel";

type State = "new" | "shelf" | "gone";

/** Moves a notice at once, saves in the background, and can take it back. */
function useNotices() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { scope } = useDesk();
  const queryKey = trpc.today.queryKey(scope);
  const { mutate } = useMutation(
    trpc.setNotice.mutationOptions({
      onError: () => toast("That was not saved. Check your connection and try again."),
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.today.pathKey() }),
    }),
  );
  const set = async (notice: Notice, state: State) => {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, (data) => {
      if (!data) return data;
      const others = (list: Notice[]) => list.filter((n) => n.threadId !== notice.threadId);
      return {
        ...data,
        notices: state === "new" ? [notice, ...others(data.notices)] : others(data.notices),
        shelf: state === "shelf" ? [notice, ...others(data.shelf)] : others(data.shelf),
      };
    });
    mutate({ threadId: notice.threadId, state });
  };
  return (notice: Notice, state: State, before: State, message: string) => {
    set(notice, state);
    const id = `notice-${notice.threadId}`;
    const back = () => {
      dropUndo(id);
      toast.dismiss(id);
      set(notice, before);
    };
    pushUndo(id, back);
    toast(message, { id, duration: 8000, action: { label: "Undo", onClick: back } });
  };
}

/** News that needs no answer, one line each. Put aside, a line moves to your side and stays there. */
export function Notices() {
  const { data } = useToday();
  const move = useNotices();
  const followUps = <FollowUpsWaiting className="mb-3 wide:mb-5 wide:text-lg" />;
  if (!data?.notices.length) return followUps;
  return (
    <>
      {followUps}
      <ul aria-label="Good to know" className="mb-5 grid gap-1 wide:mb-7">
        {data.notices.slice(0, 3).map((notice) => (
          <Line
            key={notice.threadId}
            notice={notice}
            onAside={() => move(notice, "shelf", "new", "Kept aside")}
          />
        ))}
      </ul>
    </>
  );
}

function Line({ notice, onAside }: { notice: Notice; onAside: () => void }) {
  const { ref, x, dragging, leaving } = useSwipe(onAside);
  return (
    <li className="relative">
      {/* What the line leaves behind while it is being pulled away. */}
      {x !== 0 && (
        <span
          aria-hidden="true"
          className={`field absolute inset-0 flex items-center rounded-md px-3.5 font-semibold ${x > 0 ? "" : "justify-end"}`}
        >
          Keep aside
        </span>
      )}
      <div
        ref={ref}
        className="relative flex touch-pan-y items-center gap-3 rounded-md bg-hover pr-1 select-none"
        style={{
          transform: `translateX(${x}px)`,
          transition: dragging ? "none" : "transform 200ms var(--ease-out), opacity 200ms",
          opacity: leaving ? 0 : 1,
        }}
      >
        <button
          type="button"
          draggable={false}
          className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 rounded-md py-2 pl-3.5 text-left max-wide:grid-cols-1"
          onClick={() => go("today", notice.threadId)}
        >
          <span className="min-w-0 max-wide:line-clamp-3 wide:truncate">
            <MailboxTag id={notice.mailboxId} className="mr-2" />
            <span className="font-semibold">{notice.text}</span>
            <span className="ml-2 text-soft">{personName(notice.from)}</span>
          </span>
          <span className="shrink-0 text-sm text-soft">
            {notice.until ? noticeDay(notice.until) : shortTime(notice.lastMessageAt)}
          </span>
        </button>
        <button type="button" className="btn btn-text px-2.5 hover:bg-line!" onClick={onAside}>
          Keep aside
        </button>
      </div>
    </li>
  );
}

const FAR = 90;

/** Pulling sideways with a finger, a mouse or two fingers on a trackpad. */
function useSwipe(onAway: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const away = useRef(onAway);
  away.current = onAway;

  useEffect(() => {
    const line = ref.current;
    if (!line) return;
    let start: { x: number; y: number; id: number } | null = null;
    let moved = 0;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    let dragged = false;
    const show = (by: number) => {
      moved = by;
      setX(by);
    };
    const finish = () => {
      setDragging(false);
      if (Math.abs(moved) < FAR) return show(0);
      gone = true;
      setLeaving(true);
      show(Math.sign(moved) * line.offsetWidth);
      setTimeout(() => away.current(), 180);
    };
    const down = (event: PointerEvent) => {
      if (gone || event.button !== 0) return;
      dragged = false;
      start = { x: event.clientX, y: event.clientY, id: event.pointerId };
    };
    const drag = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const by = event.clientX - start.x;
      if (!line.hasPointerCapture(start.id)) {
        // A few pixels of wobble are still a click, and up and down is still scrolling.
        if (Math.abs(by) < 8 || Math.abs(event.clientY - start.y) > Math.abs(by)) return;
        line.setPointerCapture(start.id);
        dragged = true;
        setDragging(true);
      }
      show(by);
    };
    const up = () => {
      if (start && line.hasPointerCapture(start.id)) finish();
      start = null;
    };
    const cancel = () => {
      start = null;
      setDragging(false);
      show(0);
    };
    // A drag that ends on the line must not also open it.
    const click = (event: MouseEvent) => {
      if (!dragged) return;
      dragged = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const wheel = (event: WheelEvent) => {
      if (gone || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      // Otherwise the browser goes back a page.
      event.preventDefault();
      setDragging(true);
      show(moved - event.deltaX);
      clearTimeout(settle);
      if (Math.abs(moved) >= FAR) finish();
      else settle = setTimeout(finish, 160);
    };
    line.addEventListener("pointerdown", down);
    line.addEventListener("pointermove", drag);
    line.addEventListener("pointerup", up);
    line.addEventListener("pointercancel", cancel);
    line.addEventListener("click", click, true);
    line.addEventListener("wheel", wheel, { passive: false });
    return () => {
      clearTimeout(settle);
      line.removeEventListener("pointerdown", down);
      line.removeEventListener("pointermove", drag);
      line.removeEventListener("pointerup", up);
      line.removeEventListener("pointercancel", cancel);
      line.removeEventListener("click", click, true);
      line.removeEventListener("wheel", wheel);
    };
  }, []);
  return { ref, x, dragging, leaving };
}

/** The way to the shelf. It sits in the last line of your side, and only while there is something on it. */
export function AsideButton() {
  const { open } = useDesk();
  const count = useToday().data?.shelf.length ?? 0;
  if (!count) return null;
  return (
    <span key={count} className="arrive ml-auto">
      <Act
        name={`Kept aside ${count}`}
        keys="A"
        aria-label={`Kept aside, ${count}`}
        onClick={() => open({ kind: "aside" })}
      />
    </span>
  );
}

export function KeptAside() {
  const { data } = useToday();
  const { close } = useDesk();
  const move = useNotices();
  const shelf = data?.shelf ?? [];
  return (
    <Panel title="Kept aside">
      {shelf.length ? (
        <>
          <ul className="-mx-3">
            {shelf.map((notice) => (
              <li
                key={notice.threadId}
                className="flex items-start gap-2 rounded-lg pr-1 hover:bg-hover"
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 rounded-lg px-3 py-2.5 text-left"
                  onClick={() => {
                    close();
                    go("today", notice.threadId);
                  }}
                >
                  <span className="block font-semibold text-pretty">{notice.text}</span>
                  <span className="mt-0.5 block text-soft">
                    <MailboxTag id={notice.mailboxId} className="mr-2" />
                    {personName(notice.from)},{" "}
                    {notice.until ? noticeDay(notice.until) : shortTime(notice.lastMessageAt)}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn-icon mt-1.5"
                  aria-label={`Remove: ${notice.text}`}
                  title="Remove"
                  onClick={() => move(notice, "gone", "shelf", "Removed")}
                >
                  <X size={14} weight="bold" />
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-soft">
            Each one stays until you remove it, or until the day after its date.
          </p>
        </>
      ) : (
        <p className="text-soft">Nothing is kept aside.</p>
      )}
    </Panel>
  );
}
