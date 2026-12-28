import { Check, Clock, Paperclip, Star, Trash } from "@phosphor-icons/react";
import clsx from "clsx";
import { useEffect, useRef } from "react";
import { dayAndTime, isPressing, lead, peopleNames, recently, shortTime } from "@/lib/format";
import { go, isLane, type Place, places } from "@/lib/routes";
import { may } from "@/lib/team";
import type { ThreadRow } from "@/lib/trpc";
import type { Patch } from "@/lib/use-thread-actions";
import { Holder } from "../features/team";
import { useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { SnoozeMenu } from "./snooze-menu";
import { Swipeable } from "./swipe";

type Props = {
  place: Place;
  threads: ThreadRow[];
  cursor: number;
  selected: ReadonlySet<string>;
  hasMore: boolean;
  onMore: () => void;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onAct: (ids: string[], patch: Patch, message: string) => void;
};

export function ThreadList(props: Props) {
  const { place, threads, cursor, selected, hasMore, onMore, onOpen, onToggle, onAct } = props;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasMore || !end.current) return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && onMore(), {
      rootMargin: "600px",
    });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasMore, onMore]);

  if (!threads.length) return <EmptyPlace place={place} />;
  return (
    <>
      <ul className="pt-2 pb-10 pl-2 wide:pl-4">
        {threads.map((thread, index) => (
          <Row
            key={thread.id}
            thread={thread}
            place={place}
            current={index === cursor}
            selected={selected.has(thread.id)}
            onOpen={() => onOpen(thread.id)}
            onToggle={() => onToggle(thread.id)}
            onAct={(patch, message) => onAct([thread.id], patch, message)}
          />
        ))}
      </ul>
      {hasMore && (
        <div ref={end} className="p-6 text-soft">
          Loading older mail
        </div>
      )}
    </>
  );
}

/**
 * Mail that wants something is large. Mail that wants nothing is small.
 * The current row runs into your side, which shows what you can do with it.
 */
function Row({
  thread,
  place,
  current,
  selected,
  onOpen,
  onToggle,
  onAct,
}: {
  thread: ThreadRow;
  place: Place;
  current: boolean;
  selected: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onAct: (patch: Patch, message: string) => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const { tagged, boxOf } = useDesk();
  const mayFile = may(boxOf(thread.mailboxId), "answer");
  const names = peopleNames(thread.people);
  const wants = Boolean(thread.ask) && thread.status === "inbox";
  const title = wants ? lead(thread) : thread.subject;
  const gist = thread.summary ?? thread.snippet;
  return (
    <Swipeable
      ref={row}
      row={thread}
      onAct={onAct}
      className={clsx(
        "group relative grid scroll-my-2 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-start gap-x-1 rounded-l-lg pr-4 pl-1.5 wide:pr-6",
        current
          ? "wide:field wide:pr-8 max-wide:mr-2 max-wide:rounded-lg max-wide:hover:bg-hover"
          : "mr-2 rounded-lg hover:bg-hover",
      )}
    >
      <label
        className={clsx(
          "z-10 grid w-7 cursor-pointer place-items-center self-start",
          wants ? "h-[2.875rem]" : "h-[2.625rem]",
        )}
      >
        <input
          type="checkbox"
          className="peer sr-only"
          checked={selected}
          onChange={onToggle}
          aria-label={`Select ${thread.subject}`}
        />
        <span
          className={clsx(
            "size-4 place-items-center rounded-sm border border-soft peer-checked:grid peer-checked:border-go peer-checked:bg-go peer-checked:text-on-go peer-focus-visible:grid peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink group-hover:grid",
            selected ? "grid" : "hidden",
          )}
        >
          {selected && <Check size={11} weight="bold" />}
        </span>
        {thread.unread && !selected && (
          <span
            className="size-2 rounded-full bg-go peer-focus-visible:hidden group-hover:hidden"
            title="Unread"
          />
        )}
      </label>

      <button
        type="button"
        onClick={onOpen}
        aria-current={current || undefined}
        className={clsx(
          "min-w-0 rounded-md text-left -outline-offset-2",
          wants
            ? "py-3 max-wide:col-span-2 max-wide:pb-0"
            : "flex items-baseline gap-2.5 py-2.5 max-wide:block",
        )}
      >
        {wants ? (
          <span className="block vast:grid vast:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)] vast:gap-x-14">
            <span className="block min-w-0">
              <span className="block text-xl leading-6 font-[620] wide:truncate">{title}</span>
              <span className="mt-0.5 flex items-baseline gap-2 text-soft">
                <MailboxTag id={thread.mailboxId} className="shrink-0" />
                <span className={clsx("shrink-0", thread.unread && "font-semibold text-ink")}>
                  {names}
                </span>
                <span className="min-w-0 truncate">{thread.subject}</span>
                {thread.messageCount > 1 && (
                  <span className="shrink-0 text-sm">{thread.messageCount} messages</span>
                )}
              </span>
            </span>
            {/* A large screen has room for what it is about, so more can be decided from the list. */}
            <span className="line-clamp-2 pt-0.5 text-pretty text-soft max-vast:hidden">
              {gist}
            </span>
          </span>
        ) : (
          <>
            <span
              className={clsx(
                "w-36 shrink-0 truncate max-wide:block max-wide:w-auto",
                thread.unread ? "font-semibold" : "text-soft",
              )}
            >
              {names}
            </span>
            {tagged && (
              <span className="w-24 shrink-0 max-wide:float-right max-wide:w-auto">
                <MailboxTag id={thread.mailboxId} className="max-w-full!" />
              </span>
            )}
            <span
              className={clsx(
                "truncate max-wide:mt-0.5 max-wide:block",
                thread.unread ? "font-semibold" : "font-medium",
              )}
            >
              {title}
            </span>
            <span className="min-w-0 flex-1 truncate text-soft max-wide:hidden">{gist}</span>
          </>
        )}
        {thread.unread && <span className="sr-only">, unread</span>}
      </button>

      <span
        className={clsx(
          "pointer-events-none flex shrink-0 wide:group-focus-within:invisible wide:group-hover:invisible vast:min-w-36 items-center justify-end gap-2.5 pl-3 text-soft",
          wants
            ? "h-[3rem] max-wide:col-span-2 max-wide:col-start-2 max-wide:mt-1 max-wide:mb-3 max-wide:h-5 max-wide:flex-row-reverse max-wide:justify-self-start max-wide:pl-0"
            : "h-[2.625rem] text-sm",
        )}
      >
        <Holder id={thread.holder} />
        {thread.starred && (
          <Star size={14} weight="fill" className="text-gold" aria-label="Starred" />
        )}
        {thread.hasAttachments && <Paperclip size={14} aria-label="Has attachments" />}
        {place === "snoozed" && thread.snoozedUntil ? (
          <span>Back {dayAndTime(thread.snoozedUntil)}</span>
        ) : thread.lane === "waiting" && thread.seenAt ? (
          <span>Opened {recently(thread.seenAt).replace(/ at .*/, "")}</span>
        ) : thread.dueAt && isLane(place) ? (
          <span className={clsx("font-semibold", isPressing(thread.dueAt) && "text-ember")}>
            {dayAndTime(thread.dueAt)}
          </span>
        ) : (
          <span>{shortTime(thread.lastMessageAt)}</span>
        )}
      </span>

      <span
        className={clsx(
          "absolute top-px right-4 hidden items-center pl-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 wide:flex",
          current ? "bg-field wide:right-6" : "bg-hover",
          wants ? "h-[2.875rem]" : "h-[2.5rem]",
        )}
      >
        {mayFile && thread.status !== "done" && (
          <button
            type="button"
            className="btn-icon"
            aria-label={`Mark ${thread.subject} done`}
            title="Done"
            onClick={() => onAct({ status: "done" }, "Marked done")}
          >
            <Check size={16} />
          </button>
        )}
        {mayFile && thread.status === "inbox" && (
          <SnoozeMenu onPick={(until) => onAct({ snoozedUntil: until }, "Snoozed")}>
            <button
              type="button"
              className="btn-icon"
              aria-label={`Snooze ${thread.subject}`}
              title="Snooze"
            >
              <Clock size={16} />
            </button>
          </SnoozeMenu>
        )}
        {mayFile && thread.status !== "trash" && (
          <button
            type="button"
            className="btn-icon"
            aria-label={`Move ${thread.subject} to trash`}
            title="Move to trash"
            onClick={() => onAct({ status: "trash" }, "Moved to trash")}
          >
            <Trash size={16} />
          </button>
        )}
      </span>
    </Swipeable>
  );
}

export function EmptyPlace({ place }: { place: Place }) {
  const text = places.find((p) => p.id === place)?.empty;
  return (
    <div className="column pt-16">
      <h1 className="flare max-w-[14em] text-3xl">{text}</h1>
      <button type="button" className="btn btn-line mt-6" onClick={() => go("today")}>
        Go to Today{" "}
        <span aria-hidden="true" className="key max-wide:hidden">
          T
        </span>
      </button>
    </div>
  );
}

export function ListSkeleton() {
  return (
    <div className="grid gap-6 px-6 pt-6 wide:pl-12" role="status" aria-label="Loading mail">
      {[62, 48, 70, 55].map((width) => (
        <div key={width} className="grid gap-2.5">
          <span className="wait h-5" style={{ width: `${width}%` }} />
          <span className="wait h-3.5 w-1/3" />
        </div>
      ))}
    </div>
  );
}
