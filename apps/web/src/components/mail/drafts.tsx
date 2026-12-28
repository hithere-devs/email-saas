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
    <ul className="py-2 pr-2 pl-2 wide:pl-4">
      {data.map((draft) => {
        const editable = draft.status === "draft" || draft.status === "failed";
        return (
          <li key={draft.id}>
            <button
              type="button"
              disabled={!editable}
              onClick={() => onOpen(draft)}
              className="grid w-full grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-0.5 rounded-lg px-3 py-3 text-left enabled:hover:bg-hover wide:px-8"
            >
              <span className="truncate text-lg font-semibold">
                {draft.subject || "No subject"}
              </span>
              <span
                className={clsx(
                  "",
                  draft.status === "failed" ? "font-semibold text-ember" : "text-soft",
                )}
              >
                {state[draft.status]}
                {draft.status === "draft" && `, ${shortTime(draft.updatedAt)}`}
              </span>
              <span className="truncate text-soft">
                {draft.to.length ? `To ${peopleNames(draft.to)}` : "No recipient yet"}
              </span>
              {draft.error && <span className="col-span-2 text-ember">{draft.error}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
