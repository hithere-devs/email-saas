import {
  ArrowBendUpLeft,
  Check,
  Checks,
  Clock,
  CursorClick,
  Eye,
  type Icon,
  WarningCircle,
} from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { fullTime, peopleNames, plural, recently, shortTime } from "@/lib/format";
import { go } from "@/lib/routes";
import { history, stateName } from "@/lib/sent";
import { type FullMessage, type SentMail, useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { FollowUpLine, FollowUpMark } from "../features/followups/line";
import { PersonLink } from "../features/people/person-link";
import { Act, Acts } from "./answer";
import { Side, useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { EmptyPlace, ListSkeleton } from "./thread-list";

const filters = [
  { id: "all", name: "All", empty: "" },
  { id: "unopened", name: "Not opened", empty: "Everything you tracked has been opened" },
  { id: "opened", name: "Opened", empty: "No opens seen yet" },
  { id: "clicked", name: "Clicked", empty: "Nobody has clicked a link yet" },
  { id: "answered", name: "Answered", empty: "No answers yet" },
  { id: "failed", name: "Not delivered", empty: "Everything arrived, as far as is known" },
] as const;
type Filter = (typeof filters)[number]["id"];

const icons: Record<SentMail["state"], Icon> = {
  failed: WarningCircle,
  delayed: Clock,
  answered: ArrowBendUpLeft,
  clicked: CursorClick,
  opened: Eye,
  delivered: Checks,
  sent: Check,
};

/** Everything that was sent, and what became of it. */
export function Sent() {
  const trpc = useTRPC();
  const { scope, view } = useDesk();
  const [filter, setFilter] = useState<Filter>("all");
  const [at, setAt] = useState(0);
  const { data: counts } = useQuery(
    trpc.sentCounts.queryOptions(scope, { refetchInterval: 30_000 }),
  );
  const list = useInfiniteQuery(
    trpc.sent.infiniteQueryOptions(
      { filter, ...scope },
      { getNextPageParam: (page) => page.nextCursor, refetchInterval: 30_000 },
    ),
  );
  const mails = list.data?.pages.flatMap((page) => page.mails) ?? [];
  const index = Math.max(0, Math.min(at, mails.length - 1));
  const current = mails[index];
  const open = (mail: SentMail) => go("sent", mail.threadId);
  const pick = (next: Filter) => {
    setFilter(next);
    setAt(0);
  };

  useKeys(
    view.kind === "context"
      ? {
          j: () => setAt(Math.min(mails.length - 1, index + 1)),
          ArrowDown: () => setAt(Math.min(mails.length - 1, index + 1)),
          k: () => setAt(Math.max(0, index - 1)),
          ArrowUp: () => setAt(Math.max(0, index - 1)),
          Enter: current && (() => open(current)),
          o: current && (() => open(current)),
        }
      : {},
    1,
  );
  const end = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    if (!hasNextPage || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && !isFetchingNextPage && fetchNextPage(),
      { rootMargin: "600px" },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (list.isPending) return <ListSkeleton />;
  if (list.isError && !list.data)
    return (
      <div className="grid justify-items-start gap-4 p-7">
        <h1 className="flare text-2xl">Sent mail did not load</h1>
        <button type="button" className="btn btn-go" onClick={() => list.refetch()}>
          Try again
        </button>
      </div>
    );
  if (!current && filter === "all") return <EmptyPlace place="sent" />;
  return (
    <div className="pt-5 pb-10 pl-2 wide:pl-4">
      <header className="px-3 pb-3 wide:pl-8">
        <fieldset className="flex flex-wrap gap-1.5">
          <legend className="sr-only">Show</legend>
          {filters.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              className={clsx("btn h-8! px-3!", filter === id ? "btn-go" : "btn-line")}
              onClick={() => pick(id)}
            >
              {name}
            </button>
          ))}
        </fieldset>
        {counts && counts.sent > 0 && <Numbers counts={counts} />}
      </header>
      {current ? (
        <ul>
          {mails.map((mail, i) => (
            <Row
              key={mail.id}
              mail={mail}
              current={i === index}
              onOpen={() => {
                setAt(i);
                open(mail);
              }}
            />
          ))}
        </ul>
      ) : (
        <p className="px-3 pt-6 text-soft wide:pl-8">
          {filters.find((f) => f.id === filter)?.empty}
        </p>
      )}
      {hasNextPage && (
        <div ref={end} className="p-6 text-soft">
          Loading older mail
        </div>
      )}
      {current && (
        <Side>
          <div className="flex min-h-0 flex-1 flex-col max-wide:hidden">
            <Detail key={current.id} mail={current} />
            <Acts>
              <Act name="Open" keys="O" onClick={() => open(current)} />
            </Acts>
          </div>
        </Side>
      )}
    </div>
  );
}

function Numbers({
  counts,
}: {
  counts: { sent: number; opened: number; clicked: number; answered: number; failed: number };
}) {
  const parts = [
    counts.opened > 0 && `${counts.opened} opened`,
    counts.clicked > 0 && `${counts.clicked} clicked`,
    counts.answered > 0 && `${counts.answered} answered`,
    counts.failed > 0 && `${counts.failed} not delivered`,
  ].filter(Boolean);
  return (
    <p className="pt-3 text-soft">
      Last 30 days: {plural(counts.sent, "email")} sent
      {parts.length > 0 && `, ${parts.join(", ")}`}
    </p>
  );
}

function Row({ mail, current, onOpen }: { mail: SentMail; current: boolean; onOpen: () => void }) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const { tagged } = useDesk();
  const StateIcon = icons[mail.state];
  const known = !["sent", "delivered"].includes(mail.state);
  return (
    <li
      ref={row}
      className={clsx(
        "scroll-my-2 rounded-l-lg",
        current
          ? "wide:field max-wide:mr-2 max-wide:rounded-lg max-wide:hover:bg-hover"
          : "mr-2 rounded-lg hover:bg-hover",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-current={current || undefined}
        className={clsx(
          "flex w-full items-baseline gap-2.5 rounded-md py-2.5 pr-4 pl-3 text-left -outline-offset-2 max-wide:flex-wrap max-wide:gap-y-0.5 wide:pl-8",
          current ? "wide:pr-8" : "wide:pr-6",
        )}
      >
        <span className="w-36 shrink-0 truncate text-soft max-wide:w-auto max-wide:flex-1">
          {peopleNames([...mail.to, ...mail.cc])}
        </span>
        {tagged && (
          <span className="w-24 shrink-0 max-wide:w-auto">
            <MailboxTag id={mail.mailboxId} className="max-w-full!" />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate font-medium max-wide:order-last max-wide:w-full max-wide:flex-none">
          {mail.subject}
        </span>
        <span
          className={clsx(
            "flex shrink-0 items-baseline gap-1.5 text-sm wide:w-36",
            mail.state === "failed"
              ? "font-semibold text-ember"
              : known
                ? "font-semibold"
                : "text-soft",
          )}
        >
          <StateIcon
            size={15}
            weight={known ? "bold" : "regular"}
            className="translate-y-[3px]"
            aria-hidden="true"
          />
          {stateName(mail)}
          <FollowUpMark threadId={mail.threadId} />
        </span>
        <span className="w-20 shrink-0 text-right text-sm text-soft max-wide:w-auto">
          {shortTime(mail.sentAt)}
        </span>
      </button>
    </li>
  );
}

/** The selected email on your side, with its whole history. */
function Detail({ mail }: { mail: SentMail }) {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.thread.queryOptions({ id: mail.threadId }));
  const message = data?.messages.find((m) => m.id === mail.id);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-6">
      <p className="text-soft">
        To{" "}
        {[...mail.to, ...mail.cc].map((person, i) => (
          <span key={person.address}>
            {i > 0 && ", "}
            <PersonLink person={person} className="font-semibold text-ink" />
          </span>
        ))}
      </p>
      <h2 className="mt-1 text-xl font-semibold text-balance">{mail.subject}</h2>
      {message && <History message={message} answeredAt={mail.answeredAt} className="mt-6" />}
      <FollowUpLine threadId={mail.threadId} className="mt-6" history />
    </div>
  );
}

/** What happened to a sent email, one line for each thing. */
export function History({
  message,
  answeredAt = null,
  className,
}: {
  message: Pick<FullMessage, "sentAt" | "to" | "cc" | "delivery" | "tracking">;
  answeredAt?: Date | null;
  className?: string;
}) {
  return (
    <ol className={clsx("grid gap-1.5", className)} aria-label="What happened to this email">
      {history(message, answeredAt).map((step, i) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines only ever grow at the end
          key={i}
          className={clsx(
            "text-pretty break-words",
            step.trouble ? "font-semibold text-ember" : step.note ? "text-soft" : undefined,
          )}
        >
          {step.text}
          {step.at && (
            <time
              dateTime={step.at.toISOString()}
              title={fullTime(step.at)}
              className="font-normal text-soft"
            >
              {" "}
              {recently(step.at)}
            </time>
          )}
        </li>
      ))}
    </ol>
  );
}
