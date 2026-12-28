import clsx from "clsx";
import { useEffect, useRef } from "react";
import { dayName, lead, peopleNames, plural } from "@/lib/format";
import type { ThreadRow } from "@/lib/trpc";
import { MailboxTag } from "./mailbox";

type Item = Pick<
  ThreadRow,
  "id" | "mailboxId" | "ask" | "subject" | "people" | "lastMessageAt" | "unread" | "status"
>;

/**
 * On a large screen, what else is in this place stays in view beside the mail, by day.
 * Smaller screens show only the mail.
 */
export function WithRail({
  label,
  items,
  current,
  onOpen,
  skim,
  onSkim,
  children,
}: {
  label: string;
  items: Item[];
  current: string | null;
  onOpen: (id: string) => void;
  /** How much there is to skim after the rest. Left out where that does not apply. */
  skim?: number;
  onSkim?: () => void;
  children: React.ReactNode;
}) {
  const here = useRef<HTMLLIElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the current one changes
  useEffect(() => {
    here.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const row = "w-full rounded-md px-3 py-2 text-left hover:bg-hover";
  return (
    <div className="h-full vast:grid vast:grid-cols-[23rem_minmax(0,1fr)]">
      <nav
        aria-label={label}
        className="min-h-0 overflow-y-auto border-r py-3 pr-3 pl-4 max-vast:hidden"
      >
        <ul>
          {items.map((item, index) => {
            const day = dayName(item.lastMessageAt);
            const above = items[index - 1];
            const isCurrent = item.id === current;
            return (
              <li key={item.id} ref={isCurrent ? here : undefined} className="scroll-my-10">
                {(!above || dayName(above.lastMessageAt) !== day) && (
                  <h2 className={clsx("px-3 pb-1 text-sm text-soft", index > 0 && "pt-4")}>
                    {day}
                  </h2>
                )}
                <button
                  type="button"
                  aria-current={isCurrent || undefined}
                  className={clsx(row, isCurrent && "bg-hover")}
                  onClick={() => onOpen(item.id)}
                >
                  <span
                    className={clsx(
                      "line-clamp-2 leading-snug",
                      isCurrent || item.unread ? "font-semibold" : "font-medium",
                    )}
                  >
                    {item.status === "inbox" ? lead(item) : item.subject}
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-soft">
                    <MailboxTag id={item.mailboxId} className="mr-1.5" />
                    {peopleNames(item.people)}
                  </span>
                </button>
              </li>
            );
          })}
          {Boolean(skim) && (
            <li className={items.length ? "mt-4 border-t pt-3" : ""}>
              <button
                type="button"
                aria-current={current === "skim" || undefined}
                className={clsx(row, "font-medium", current === "skim" && "bg-hover font-semibold")}
                onClick={onSkim}
              >
                Skim {plural(skim ?? 0, "message")}
              </button>
            </li>
          )}
        </ul>
      </nav>
      <div className="h-full min-h-0">{children}</div>
    </div>
  );
}
