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
  shortTime,
} from "@/lib/format";
import type { FullMessage } from "@/lib/trpc";
import { InvitationCard } from "../features/calendar/invitation";
import { LookInside } from "../features/documents/look-inside";
import { PersonLink, usePeopleLinks } from "../features/people/person-link";
import { EmailBody } from "./email-body";
import { History } from "./sent";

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
  who: React.ReactNode;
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
  const leads = usePeopleLinks();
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
        const name = message.outgoing ? (message.sentBy ?? "You") : personName(message.from);
        // While the message is open, the name leads to the person and the rest of the line closes it.
        const link = isOpen && !message.outgoing && leads(message.from);
        return (
          <li key={message.id} className={isOpen ? "pt-4 pb-6" : ""}>
            <div className="-mx-2 flex items-baseline">
              {link && <PersonLink person={message.from} className="shrink-0 px-2 font-semibold" />}
              <button
                type="button"
                aria-expanded={isOpen}
                className={clsx(
                  "flex min-w-0 flex-1 items-baseline gap-3 rounded-md px-2 text-left hover:bg-hover",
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
                {link ? (
                  <span className="sr-only">Close the message from {name}</span>
                ) : (
                  <span className="shrink-0 font-semibold">{name}</span>
                )}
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
            </div>
            {isOpen && (
              <div className="pt-2">
                <InvitationCard messageId={message.id} />
                <EmailBody html={message.html} />
                <Files files={message.attachments} />
                {message.outgoing && (message.tracking || message.delivery.length > 0) && (
                  <History message={message} className="mt-6 border-t pt-4" />
                )}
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
          {file.downloadable && <LookInside source={{ attachmentId: file.id }} file={file} />}
        </li>
      ))}
    </ul>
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
