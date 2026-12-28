import clsx from "clsx";
import { lazy, Suspense } from "react";
import { initials, useTeamNames } from "@/lib/team";
import { useFeature } from "@/lib/use-features";
import { useDesk } from "../../mail/desk";

const Strip = lazy(() => import("./strip").then((m) => ({ default: m.Strip })));

/** Who has a conversation and what was said about it. Nothing at all for mail that is only yours. */
export function TeamStrip({ threadId, mailboxId }: { threadId: string; mailboxId: string }) {
  const { shared } = useDesk().boxOf(mailboxId);
  if (!shared) return null;
  return (
    <Suspense fallback={<div className="mt-6 h-11" />}>
      <Strip key={threadId} threadId={threadId} />
    </Suspense>
  );
}

export function Initials({
  name,
  me,
  className,
}: {
  name: string;
  me?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        "inline-grid h-5 min-w-5 shrink-0 place-items-center rounded-sm border border-soft px-0.5 text-[0.625rem] leading-none font-bold text-ink",
        me && "border-go! bg-go text-on-go!",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

/** In lists: a small initial for whoever has it. */
export function Holder({ id }: { id: string | null }) {
  const names = useTeamNames();
  const show = useFeature("team").feature?.settings.showHolder;
  const person = id && show ? names.find((p) => p.id === id) : null;
  if (!person) return null;
  return (
    <span title={person.me ? "You have it" : `${person.name} has it`}>
      <Initials name={person.name} me={person.me} />
      <span className="sr-only">{person.me ? "You have it" : `${person.name} has it`}</span>
    </span>
  );
}
