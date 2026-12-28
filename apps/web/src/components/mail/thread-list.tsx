import { Check, Clock, Eye, Paperclip, Star, Trash } from "@phosphor-icons/react";
import clsx from "clsx";
import { useEffect, useRef } from "react";
import { dayAndTime, isPressing, peopleNames, recently, shortTime } from "@/lib/format";
import { isLane, type Place, places } from "@/lib/routes";
import type { ThreadRow } from "@/lib/trpc";
import type { Patch } from "@/lib/use-thread-actions";
import { Postmark } from "../postmark";
import { SnoozeMenu } from "./snooze-menu";

export function ThreadList({
  place,
  threads,
  cursor,
  selected,
  hasMore,
  onMore,
  onOpen,
  onToggle,
  onAct,
}: {
  place: Place;
  threads: ThreadRow[];
  cursor: number;
  selected: Set<string>;
  hasMore: boolean;
  onMore: () => void;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onAct: (ids: string[], patch: Patch, message?: string) => void;
}) {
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
      <ul className="p-1.5 sm:p-2">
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
        <div ref={end} className="p-6 text-center text-sm text-faded">
          Loading older mail
        </div>
      )}
    </>
  );
}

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
  onAct: (patch: Patch, message?: string) => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const names = peopleNames(thread.people);
  // The request leads. Mail that wants nothing leads with its subject.
  const lead = thread.ask ?? thread.subject;
  const rest = thread.ask ? thread.subject : (thread.summary ?? thread.snippet);
  return (
    <li
      ref={row}
      className={clsx(
        "group relative grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center rounded-md sm:h-11 sm:grid-cols-[1.75rem_minmax(7rem,12rem)_minmax(0,1fr)_auto]",
        selected ? "bg-chosen" : current ? "bg-hover" : "hover:bg-hover",
      )}
    >
      <label className="z-10 grid size-7 cursor-pointer place-items-center self-start pt-3 sm:self-center sm:pt-0">
        <input
          type="checkbox"
          className="peer sr-only"
          checked={selected}
          onChange={onToggle}
          aria-label={`Select ${thread.subject}`}
        />
        <span
          className={clsx(
            "hidden size-4 place-items-center rounded-sm border border-faded peer-checked:grid peer-checked:border-ink peer-checked:bg-ink peer-checked:text-sheet peer-focus-visible:grid peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink group-hover:grid",
          )}
        >
          {selected && <Check size={11} weight="bold" />}
        </span>
        {thread.unread && !selected && (
          <span
            className={clsx(
              "size-2 rounded-full peer-focus-visible:hidden group-hover:hidden",
              thread.lane === "reply" ? "bg-stamp" : "bg-ink",
            )}
          />
        )}
      </label>

      <button
        type="button"
        onClick={onOpen}
        aria-current={current || undefined}
        className="col-span-2 col-start-2 row-start-1 grid min-w-0 grid-cols-subgrid items-center gap-y-0.5 py-2.5 text-left outline-offset-0 sm:py-0"
      >
        <span className="flex min-w-0 items-baseline gap-1.5 pr-4 text-sm">
          <span className={clsx("truncate", thread.unread ? "font-semibold" : "text-faded")}>
            {names}
          </span>
          {thread.messageCount > 1 && (
            <span className="narrow text-xs text-faded">{thread.messageCount}</span>
          )}
          {thread.unread && <span className="sr-only">, unread</span>}
        </span>
        <span className="flex min-w-0 items-baseline gap-2.5 text-[0.9375rem] max-sm:col-span-2 max-sm:row-start-2 max-sm:pr-3 sm:col-start-2">
          <span
            className={clsx(
              "min-w-0 truncate sm:shrink-0 sm:max-w-[75%]",
              thread.ask || thread.unread ? "font-semibold" : "font-medium",
            )}
          >
            {lead}
          </span>
          <span className="hidden min-w-0 truncate text-sm text-faded sm:block">{rest}</span>
        </span>
      </button>

      <span className="narrow pointer-events-none col-start-3 row-start-1 flex items-center justify-end gap-2.5 self-start pt-3 pr-3 pl-3 text-sm text-faded group-focus-within:sm:invisible group-hover:sm:invisible sm:col-start-4 sm:self-center sm:pt-0">
        {thread.starred && (
          <Star size={14} weight="fill" className="text-gold" aria-label="Starred" />
        )}
        {thread.lane === "waiting" && thread.seenAt && (
          <span className="flex items-center gap-1">
            <Eye size={14} aria-hidden="true" /> Seen{" "}
            {recently(thread.seenAt).replace(/ at .*/, "")}
          </span>
        )}
        {thread.hasAttachments && <Paperclip size={14} aria-label="Has attachments" />}
        {place === "snoozed" && thread.snoozedUntil ? (
          <span className="text-gold">Back {dayAndTime(thread.snoozedUntil)}</span>
        ) : thread.dueAt && isLane(place) ? (
          <span className={clsx("font-semibold", isPressing(thread.dueAt) && "text-stamp")}>
            {dayAndTime(thread.dueAt)}
          </span>
        ) : (
          <span>{shortTime(thread.lastMessageAt)}</span>
        )}
      </span>

      <span className="absolute right-1.5 hidden items-center rounded-md bg-hover opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 sm:flex">
        {thread.status !== "done" && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Mark ${thread.subject} done`}
            title="Done"
            onClick={() => onAct({ status: "done" }, "Marked done")}
          >
            <Check size={17} />
          </button>
        )}
        {thread.status === "inbox" && (
          <SnoozeMenu onPick={(until) => onAct({ snoozedUntil: until }, "Snoozed")}>
            <button
              type="button"
              className="icon-button"
              aria-label={`Snooze ${thread.subject}`}
              title="Snooze"
            >
              <Clock size={17} />
            </button>
          </SnoozeMenu>
        )}
        {thread.status !== "trash" && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Move ${thread.subject} to trash`}
            title="Move to trash"
            onClick={() => onAct({ status: "trash" }, "Moved to trash")}
          >
            <Trash size={17} />
          </button>
        )}
      </span>
    </li>
  );
}

export function EmptyPlace({ place }: { place: Place }) {
  const text = places.find((p) => p.id === place)?.empty;
  return (
    <div className="grid place-items-center gap-6 px-6 py-24 text-center">
      {isLane(place) && (
        <Postmark date={new Date()} className="postmark-lands w-52 text-stamp" key={place} />
      )}
      <p className="wide text-xl font-semibold text-balance">{text}</p>
    </div>
  );
}

export function ListSkeleton() {
  return (
    <div className="grid gap-1 p-3" role="status" aria-label="Loading mail">
      {[62, 48, 70, 55, 40, 66].map((width) => (
        <div key={width} className="flex h-11 items-center gap-6 px-6">
          <span className="h-3 w-28 rounded-sm bg-hover" />
          <span className="h-3 rounded-sm bg-hover" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}
