import { File } from "@phosphor-icons/react";
import clsx from "clsx";
import { useEffect, useState } from "react";
import {
  deadline,
  fileSize,
  fullTime,
  isPressing,
  lead,
  personName,
  recently,
  shortTime,
} from "@/lib/format";
import type { FullMessage } from "@/lib/trpc";
import { EmailBody } from "./email-body";

/** What a conversation wants, in the words you would use yourself. The subject comes second. */
export function Wanted({
  who,
  tag,
  day,
  subject,
  ask,
  dueAt,
  note,
  summary,
}: {
  who: string;
  /** Whose mail this is, when several mailboxes are in view. */
  tag?: React.ReactNode;
  /** The day it arrived, for a queue that goes back in time. */
  day?: string;
  subject: string;
  ask: string | null;
  dueAt: Date | null;
  note?: string;
  summary: string | null;
}) {
  return (
    <header>
      <p className="text-lg text-soft">
        {tag}
        <span className="font-semibold text-ink">{who}</span>
        {day && <span className="ml-2.5 text-ink">{day}</span>}
        {ask && <span className="ml-2.5">{subject}</span>}
      </p>
      <h1 className="flare mt-1.5 text-3xl">{lead({ ask, subject })}</h1>
      {(dueAt || note) && (
        <p className="mt-2.5 text-lg text-soft">
          {dueAt && (
            <span className={clsx("font-semibold", isPressing(dueAt) ? "text-ember" : "text-ink")}>
              {deadline(dueAt)}
            </span>
          )}
          {dueAt && note && ". "}
          {note}
        </p>
      )}
      {summary && <p className="mt-3 text-lg leading-normal text-pretty text-soft">{summary}</p>}
    </header>
  );
}

export function Messages({ messages, all }: { messages: FullMessage[]; all?: boolean }) {
  const last = messages.at(-1)?.id;
  const [open, setOpen] = useState(
    () => new Set(all ? messages.map((m) => m.id) : last ? [last] : []),
  );
  // A reply that arrives while reading opens too.
  useEffect(() => {
    if (last) setOpen((ids) => new Set([...ids, last]));
  }, [last]);
  return (
    <ol className="divide-y border-t">
      {messages.map((message) => {
        const isOpen = open.has(message.id);
        const name = message.outgoing ? "You" : personName(message.from);
        return (
          <li key={message.id} className={isOpen ? "pt-4 pb-6" : ""}>
            <button
              type="button"
              aria-expanded={isOpen}
              className={clsx(
                "-mx-2 flex w-[calc(100%+1rem)] items-baseline gap-3 rounded-md px-2 text-left hover:bg-hover",
                isOpen ? "py-1" : "py-3",
              )}
              onClick={() =>
                setOpen((ids) => {
                  const next = new Set(ids);
                  if (!next.delete(message.id)) next.add(message.id);
                  return next;
                })
              }
            >
              <span className="shrink-0 font-semibold">{name}</span>
              <span className="min-w-0 flex-1 truncate text-soft">
                {isOpen
                  ? `to ${[...message.to, ...message.cc].map(personName).join(", ")}`
                  : message.text.replace(/\s+/g, " ")}
              </span>
              <time
                className="shrink-0 text-sm text-soft"
                dateTime={message.sentAt.toISOString()}
                title={fullTime(message.sentAt)}
              >
                {shortTime(message.sentAt)}
              </time>
            </button>
            {isOpen && (
              <div className="pt-2">
                <EmailBody html={message.html} />
                <Files files={message.attachments} />
                {message.tracking && <Receipt tracking={message.tracking} />}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Files({ files }: { files: FullMessage["attachments"] }) {
  if (!files.length) return null;
  return (
    <ul className="mt-5 grid gap-1.5">
      {files.map((file) => (
        <li key={file.id} className="flex items-center gap-2">
          <File size={16} className="shrink-0 text-soft" aria-hidden="true" />
          {file.downloadable ? (
            <a
              className="link truncate font-medium"
              title={`Download ${file.name}`}
              href={`/api/attachments/${file.id}`}
              download={file.name}
            >
              {file.name}
            </a>
          ) : (
            <span className="truncate font-medium" title={file.name}>
              {file.name}
            </span>
          )}
          <span className="shrink-0 text-sm text-soft">{fileSize(file.size)}</span>
        </li>
      ))}
    </ul>
  );
}

/** What is known about a tracked message, worded no more strongly than the evidence allows. */
function Receipt({ tracking }: { tracking: NonNullable<FullMessage["tracking"]> }) {
  const { opens, lastOpenedAt, autoLoadedAt, links } = tracking;
  const clicked = links.filter((link) => link.clicks > 0);
  const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
  return (
    <div className="mt-5 grid gap-1 text-soft">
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
  );
}

export function ConversationSkeleton() {
  return (
    <div className="column grid gap-4 pt-10" role="status" aria-label="Loading conversation">
      <span className="wait h-4 w-1/4" />
      <span className="wait h-8 w-3/4" />
      <span className="wait h-4 w-full" />
      <span className="wait h-4 w-2/3" />
    </div>
  );
}
