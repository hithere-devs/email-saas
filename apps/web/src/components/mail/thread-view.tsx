import { Menu } from "@base-ui/react/menu";
import {
  ArrowBendUpLeft,
  ArrowLeft,
  CaretDown,
  CaretUp,
  Check,
  Clock,
  DotsThree,
  Eye,
  EyeSlash,
  File,
  Sparkle,
  Star,
  Trash,
  Tray,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { textToHtml } from "@/lib/clean-html";
import {
  dayAndTime,
  fileSize,
  fullTime,
  isPressing,
  personName,
  recently,
  shortTime,
} from "@/lib/format";
import { lanes } from "@/lib/routes";
import { type FullMessage, type FullThread, type Person, useTRPC } from "@/lib/trpc";
import type { Patch } from "@/lib/use-thread-actions";
import { Composer, type Draft } from "./composer";
import { EmailBody } from "./email-body";
import { SnoozeMenu } from "./snooze-menu";

type Props = {
  id: string;
  myAddress: string;
  position: { index: number; total: number } | null;
  replying: boolean;
  onReplying: (open: boolean) => void;
  snoozing: boolean;
  onSnoozing: (open: boolean) => void;
  onBack: () => void;
  onStep: (by: 1 | -1) => void;
  onAct: (patch: Patch, message?: string) => void;
  /** Changes that finish with this conversation and move to the next one. */
  onFinish: (patch: Patch, message: string) => void;
  onSent: () => void;
  onUnsend: (draft: Draft) => void;
};

export function ThreadView(props: Props) {
  const trpc = useTRPC();
  const { data, isPending, error, refetch } = useQuery(trpc.thread.queryOptions({ id: props.id }));
  if (isPending)
    return (
      <div className="grid gap-4 p-8" role="status" aria-label="Loading conversation">
        <span className="h-6 w-2/5 rounded-sm bg-hover" />
        <span className="h-3 w-3/5 rounded-sm bg-hover" />
        <span className="h-3 w-1/2 rounded-sm bg-hover" />
      </div>
    );
  if (error)
    return (
      <div className="grid justify-items-start gap-4 p-8">
        <p className="font-medium">{error.message}</p>
        <span className="flex gap-2">
          <button type="button" className="button button-line" onClick={props.onBack}>
            Back to the list
          </button>
          <button type="button" className="button button-quiet" onClick={() => refetch()}>
            Try again
          </button>
        </span>
      </div>
    );
  return <Loaded key={data.id} thread={data} {...props} />;
}

function Loaded({ thread, ...props }: Props & { thread: FullThread }) {
  const { onAct, onFinish } = props;
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (thread.unread) onAct({ unread: false });
  }, [thread.unread, onAct]);
  const inInbox = thread.status === "inbox";

  return (
    <article className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b px-2 py-1.5 sm:px-3">
        <button
          type="button"
          className="icon-button"
          aria-label="Back to the list"
          title="Back (Esc)"
          onClick={props.onBack}
        >
          <ArrowLeft size={18} />
        </button>
        {props.position && (
          <span className="flex items-center">
            <button
              type="button"
              className="icon-button"
              aria-label="Previous conversation"
              title="Previous (K)"
              disabled={props.position.index === 0}
              onClick={() => props.onStep(-1)}
            >
              <CaretUp size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Next conversation"
              title="Next (J)"
              disabled={props.position.index >= props.position.total - 1}
              onClick={() => props.onStep(1)}
            >
              <CaretDown size={16} />
            </button>
            <span className="narrow hidden px-2 text-sm text-faded sm:inline">
              {props.position.index + 1} of {props.position.total}
            </span>
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {inInbox ? (
            <button
              type="button"
              className="button button-line"
              onClick={() => onFinish({ status: "done" }, "Marked done")}
            >
              <Check size={16} /> Done <span className="key hidden sm:grid">E</span>
            </button>
          ) : (
            <button
              type="button"
              className="button button-line"
              onClick={() =>
                onFinish({ status: "inbox", snoozedUntil: null }, "Moved back to your lanes")
              }
            >
              <Tray size={16} /> Move back
            </button>
          )}
          {inInbox && (
            <SnoozeMenu
              open={props.snoozing}
              onOpenChange={props.onSnoozing}
              onPick={(until) =>
                onFinish({ snoozedUntil: until }, `Snoozed until ${dayAndTime(until)}`)
              }
            >
              <button type="button" className="icon-button" aria-label="Snooze" title="Snooze (H)">
                <Clock size={18} />
              </button>
            </SnoozeMenu>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={thread.starred ? "Remove star" : "Star"}
            aria-pressed={thread.starred}
            title="Star (S)"
            onClick={() => onAct({ starred: !thread.starred })}
          >
            <Star
              size={18}
              weight={thread.starred ? "fill" : "regular"}
              className={thread.starred ? "text-gold" : ""}
            />
          </button>
          {thread.status !== "trash" && (
            <button
              type="button"
              className="icon-button"
              aria-label="Move to trash"
              title="Move to trash (#)"
              onClick={() => onFinish({ status: "trash" }, "Moved to trash")}
            >
              <Trash size={18} />
            </button>
          )}
          <MoreMenu thread={thread} onFinish={onFinish} />
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-6xl gap-x-12 px-4 pt-6 pb-10 sm:px-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
          <header className="lg:col-span-2">
            <h1 className="wide text-2xl font-bold text-balance sm:text-[1.75rem]">
              {thread.subject}
            </h1>
            {thread.labels.length > 0 && (
              <p className="mt-2 flex gap-2 text-sm text-faded">{thread.labels.join(", ")}</p>
            )}
          </header>
          <Notes thread={thread} />
          <div className="min-w-0 lg:col-start-1 lg:row-start-2">
            <Messages messages={thread.messages} />
            <Reply thread={thread} {...props} />
          </div>
        </div>
      </div>
    </article>
  );
}

/** Margin notes: what the conversation wants, and what the reader needs to answer it. */
function Notes({ thread }: { thread: FullThread }) {
  const files = thread.messages.flatMap((m) => m.attachments);
  if (!thread.ask && !thread.summary && !files.length) return null;
  return (
    <aside className="my-6 grid content-start gap-5 text-sm lg:sticky lg:top-6 lg:col-start-2 lg:row-start-2 lg:mb-0 lg:self-start">
      {thread.ask && (
        <div
          className={clsx(
            "border-l-3 pl-4",
            thread.lane === "reply" ? "border-stamp" : "border-faded",
          )}
        >
          <p className="text-base leading-snug font-semibold text-balance">{thread.ask}</p>
          {thread.dueAt && (
            <p
              className={clsx(
                "narrow mt-1 font-semibold",
                isPressing(thread.dueAt) ? "text-stamp" : "text-faded",
              )}
            >
              By {dayAndTime(thread.dueAt).replace(/^To/, "to")}
            </p>
          )}
        </div>
      )}
      {thread.summary && <p className="leading-relaxed text-faded">{thread.summary}</p>}
      {files.length > 0 && (
        <ul className="grid gap-2">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-2">
              <File size={16} className="shrink-0 text-faded" />
              <span className="truncate" title={file.name}>
                {file.name}
              </span>
              <span className="narrow ml-auto shrink-0 text-faded">{fileSize(file.size)}</span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

function Messages({ messages }: { messages: FullMessage[] }) {
  const last = messages.at(-1)?.id;
  const [open, setOpen] = useState(() => new Set(last ? [last] : []));
  // A reply that arrives while reading opens too.
  useEffect(() => {
    if (last) setOpen((ids) => new Set([...ids, last]));
  }, [last]);
  return (
    <ol className="mt-4 divide-y">
      {messages.map((message) => {
        const isOpen = open.has(message.id);
        const name = message.outgoing ? "You" : personName(message.from);
        return (
          <li key={message.id} className="py-4">
            <button
              type="button"
              aria-expanded={isOpen}
              className="flex w-full items-baseline gap-3 rounded-sm text-left text-sm"
              onClick={() =>
                setOpen((ids) => {
                  const next = new Set(ids);
                  if (!next.delete(message.id)) next.add(message.id);
                  return next;
                })
              }
            >
              <span className="shrink-0 font-semibold">{name}</span>
              <span className="min-w-0 flex-1 truncate text-faded">
                {isOpen
                  ? `to ${[...message.to, ...message.cc].map(personName).join(", ")}`
                  : message.text.replace(/\s+/g, " ")}
              </span>
              <time
                className="narrow shrink-0 text-faded"
                dateTime={message.sentAt.toISOString()}
                title={fullTime(message.sentAt)}
              >
                {shortTime(message.sentAt)}
              </time>
            </button>
            {isOpen && (
              <div className="pt-4">
                <EmailBody html={message.html} />
                {message.tracking && <Receipt tracking={message.tracking} />}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** What is known about a tracked message, worded no more strongly than the evidence allows. */
function Receipt({ tracking }: { tracking: NonNullable<FullMessage["tracking"]> }) {
  const { opens, lastOpenedAt, autoLoadedAt, links } = tracking;
  const clicked = links.filter((link) => link.clicks > 0);
  const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
  return (
    <div className="mt-5 flex items-start gap-2.5 text-sm text-faded">
      {opens ? <Eye size={17} className="mt-0.5" /> : <EyeSlash size={17} className="mt-0.5" />}
      <div className="grid gap-1">
        {opens && lastOpenedAt ? (
          <p>
            <span className="font-semibold text-ink">Opened {times(opens)}</span>, last{" "}
            {recently(lastOpenedAt)}
          </p>
        ) : autoLoadedAt ? (
          <p>Their mail app loads images by itself, so opens can't be seen.</p>
        ) : (
          <p>No opens seen yet</p>
        )}
        {clicked.map((link) => (
          <p key={link.url} className="break-all">
            Clicked {times(link.clicks)}: {link.url.replace(/^https?:\/\//, "")}
          </p>
        ))}
      </div>
    </div>
  );
}

function replyDraft(thread: FullThread, myAddress: string): { draft: Draft; prepared: boolean } {
  if (thread.draft) return { draft: thread.draft, prepared: false };
  const isMe = (p: Person) => p.address.toLowerCase() === myAddress.toLowerCase();
  const unique = (people: Person[]) => [
    ...new Map(people.filter((p) => !isMe(p)).map((p) => [p.address, p])).values(),
  ];
  const last = thread.messages.at(-1);
  const to = last ? unique(last.outgoing ? last.to : [last.from, ...last.to]) : [];
  return {
    prepared: Boolean(thread.preparedReply),
    draft: {
      id: crypto.randomUUID(),
      mailboxId: thread.mailboxId,
      threadId: thread.id,
      to,
      cc: last ? unique(last.cc).filter((p) => !to.some((t) => t.address === p.address)) : [],
      bcc: [],
      subject: /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`,
      html: thread.preparedReply ? textToHtml(thread.preparedReply) : "",
      track: false,
    },
  };
}

function Reply({
  thread,
  myAddress,
  replying,
  onReplying,
  onSent,
  onUnsend,
}: Props & { thread: FullThread }) {
  // One draft per visit, so background refreshes never replace what is being typed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt when the reply is opened
  const { draft, prepared } = useMemo(() => replyDraft(thread, myAddress), [thread.id, replying]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The editor grows once its text is in, so keep the Send button in view while it settles.
    if (!replying || !box.current) return;
    const element = box.current;
    const observer = new ResizeObserver(() => element.scrollIntoView({ block: "nearest" }));
    observer.observe(element);
    const settle = setTimeout(() => observer.disconnect(), 400);
    return () => {
      clearTimeout(settle);
      observer.disconnect();
    };
  }, [replying]);
  if (replying)
    return (
      <div
        ref={box}
        className="mt-2 scroll-mb-6 rounded-lg border bg-sheet px-4 pt-1 pb-3 shadow-lift"
      >
        <Composer
          draft={draft}
          note={
            prepared ? "This reply was written for you. Check it before you send it." : undefined
          }
          onClose={() => onReplying(false)}
          onSent={onSent}
          onUnsend={onUnsend}
        />
      </div>
    );
  const preview = thread.draft
    ? "Continue your draft"
    : thread.preparedReply?.split("\n\n").slice(1).join(" ").replace(/\s+/g, " ");
  return (
    <button
      type="button"
      onClick={() => onReplying(true)}
      className="mt-2 flex w-full items-center gap-3 rounded-lg border px-4 py-3.5 text-left hover:bg-hover"
    >
      <ArrowBendUpLeft size={18} className="shrink-0" />
      <span className="shrink-0 text-sm font-semibold">
        {thread.draft ? "Draft" : prepared ? "Reply ready" : "Reply"}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm text-faded">{preview}</span>
      <span className="key hidden sm:grid">R</span>
    </button>
  );
}

function MoreMenu({ thread, onFinish }: Pick<Props, "onFinish"> & { thread: FullThread }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: ai } = useQuery(
    trpc.server.queryOptions(undefined, { staleTime: Number.POSITIVE_INFINITY }),
  );
  const sort = useMutation(
    trpc.sortWithAi.mutationOptions({
      onSuccess: () => {
        toast("Read again and sorted");
        queryClient.invalidateQueries({ queryKey: trpc.thread.pathKey() });
        queryClient.invalidateQueries({ queryKey: trpc.threads.pathKey() });
        queryClient.invalidateQueries({ queryKey: trpc.counts.pathKey() });
      },
      onError: () => toast("The AI model did not answer. Check that it is running."),
    }),
  );
  const unsubscribe = thread.messages.findLast((m) => m.unsubscribeUrl)?.unsubscribeUrl;
  return (
    <Menu.Root>
      <Menu.Trigger className="icon-button" aria-label="More actions">
        {sort.isPending ? (
          <Sparkle size={18} className="animate-pulse" />
        ) : (
          <DotsThree size={20} weight="bold" />
        )}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" className="z-50">
          <Menu.Popup className="popup">
            <Menu.Item
              className="popup-item"
              onClick={() => onFinish({ unread: true }, "Marked unread")}
            >
              Mark unread
            </Menu.Item>
            {ai?.chat && (
              <Menu.Item className="popup-item" onClick={() => sort.mutate({ id: thread.id })}>
                Read again with AI
              </Menu.Item>
            )}
            {unsubscribe && /^https:/.test(unsubscribe) && (
              <Menu.Item
                className="popup-item"
                render={
                  <a href={unsubscribe} target="_blank" rel="noopener noreferrer">
                    Open the unsubscribe page
                  </a>
                }
              />
            )}
            <Menu.Separator className="my-1.5 border-t" />
            <Menu.Group>
              <Menu.GroupLabel className="px-2.5 py-1 text-xs text-faded">Move to</Menu.GroupLabel>
              {lanes
                .filter((lane) => lane.id !== thread.lane || thread.status !== "inbox")
                .map((lane) => (
                  <Menu.Item
                    key={lane.id}
                    className="popup-item"
                    onClick={() =>
                      onFinish(
                        { lane: lane.id, status: "inbox", snoozedUntil: null },
                        `Moved to ${lane.name}`,
                      )
                    }
                  >
                    {lane.name}
                  </Menu.Item>
                ))}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
