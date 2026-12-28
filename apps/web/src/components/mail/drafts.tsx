import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { peopleNames, shortTime } from "@/lib/format";
import { type Outgoing, useTRPC } from "@/lib/trpc";
import { EmptyPlace, ListSkeleton } from "./thread-list";

const state = {
  draft: "Draft",
  queued: "Sending soon",
  sending: "Sending",
  failed: "Not sent",
  sent: "Sent",
};

export function Drafts({ onOpen }: { onOpen: (draft: Outgoing) => void }) {
  const trpc = useTRPC();
  const { data, isPending } = useQuery(trpc.outgoing.queryOptions());
  if (isPending) return <ListSkeleton />;
  if (!data?.length) return <EmptyPlace place="drafts" />;
  return (
    <ul className="p-2">
      {data.map((draft) => {
        const editable = draft.status === "draft" || draft.status === "failed";
        return (
          <li key={draft.id}>
            <button
              type="button"
              disabled={!editable}
              onClick={() => onOpen(draft)}
              className="grid w-full grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-0.5 rounded-md px-4 py-3 text-left text-sm enabled:hover:bg-hover sm:grid-cols-[12rem_1fr_auto]"
            >
              <span className="truncate text-faded">{peopleNames(draft.to)}</span>
              <span className="min-w-0 max-sm:col-span-2 max-sm:row-start-2">
                <span className="block truncate text-[0.9375rem] font-medium">
                  {draft.subject || "No subject"}
                </span>
                {draft.error && <span className="block text-stamp">{draft.error}</span>}
              </span>
              <span
                className={clsx(
                  "narrow",
                  draft.status === "failed" ? "font-semibold text-stamp" : "text-faded",
                )}
              >
                {state[draft.status]}
                {draft.status === "draft" && `, ${shortTime(draft.updatedAt)}`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
