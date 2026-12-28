import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTRPC } from "./trpc";

/** The user's mailboxes, watched closely while older mail is still coming in. */
export function useMailboxes() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const mailboxes = useQuery(
    trpc.mailboxes.queryOptions(undefined, {
      refetchInterval: (query) =>
        query.state.data?.some((box) => box.syncState === "importing") ? 3000 : 15_000,
    }),
  );
  // Changes from Gmail show up as soon as a sync has finished, not on the next slow refresh.
  const synced = mailboxes.data?.map((box) => `${box.importedThreads}@${box.syncedAt}`).join();
  useEffect(() => {
    if (!synced) return;
    for (const queryKey of [
      trpc.threads.pathKey(),
      trpc.counts.pathKey(),
      trpc.today.pathKey(),
      trpc.thread.pathKey(),
    ])
      queryClient.invalidateQueries({ queryKey });
  }, [synced, queryClient, trpc]);
  return mailboxes;
}
