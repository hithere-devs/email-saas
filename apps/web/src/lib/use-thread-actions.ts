import { type InfiniteData, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { type ThreadPage, type ThreadRow, useTRPC } from "./trpc";
import { dropUndo, pushUndo } from "./undo";

export type Patch = Partial<
  Pick<ThreadRow, "unread" | "starred" | "snoozedUntil" | "lane" | "labels"> & {
    // Nobody puts mail among the new senders by hand.
    status: Exclude<ThreadRow["status"], "held">;
  }
>;
type Pages = InfiniteData<ThreadPage>;

/** Changes threads on screen at once, saves in the background, and offers Undo. */
export function useThreadActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { mutateAsync } = useMutation(
    trpc.updateThreads.mutationOptions({
      onMutate: async ({ ids, patch }) => {
        const listKey = trpc.threads.pathKey();
        await queryClient.cancelQueries({ queryKey: listKey });
        const lists = queryClient.getQueriesData<Pages>({ queryKey: listKey });
        const leaves = Boolean(patch.status || patch.lane || "snoozedUntil" in patch);
        queryClient.setQueriesData<Pages>({ queryKey: listKey }, (data) =>
          data
            ? {
                ...data,
                pages: data.pages.map((page) => ({
                  ...page,
                  threads: leaves
                    ? page.threads.filter((t) => !ids.includes(t.id))
                    : page.threads.map((t) => (ids.includes(t.id) ? { ...t, ...patch } : t)),
                })),
              }
            : data,
        );
        for (const id of ids) {
          queryClient.setQueryData(trpc.thread.queryKey({ id }), (data) =>
            data ? { ...data, ...patch } : data,
          );
        }
        return { lists };
      },
      onError: (_error, _input, context) => {
        for (const [key, data] of context?.lists ?? []) queryClient.setQueryData(key, data);
        toast("That change was not saved. Check your connection and try again.");
      },
      onSettled: (_data, _error, { ids }) => {
        queryClient.invalidateQueries({ queryKey: trpc.threads.pathKey() });
        queryClient.invalidateQueries({ queryKey: trpc.counts.pathKey() });
        queryClient.invalidateQueries({ queryKey: trpc.folders.pathKey() });
        queryClient.invalidateQueries({ queryKey: trpc.today.pathKey() });
        for (const id of ids)
          queryClient.invalidateQueries({ queryKey: trpc.thread.queryKey({ id }) });
      },
    }),
  );
  const change = useRef(mutateAsync);
  change.current = mutateAsync;

  return useCallback((ids: string[], patch: Patch, message?: string, onUndo?: () => void) => {
    if (!ids.length) return;
    // Each change waits for its own answer, so quick presses can all be undone.
    change
      .current({ ids, patch })
      .then((before) => {
        if (!before.length && message) {
          onUndo?.();
          return void toast("Nothing changed. You can only read this shared mailbox.");
        }
        if (!message) return;
        const step = crypto.randomUUID();
        const revert = () => {
          dropUndo(step);
          toast.dismiss("thread-action");
          onUndo?.();
          for (const { id, ...values } of before) {
            // Marking done also marks read, so whether it was read goes back together with the status.
            const earlier = Object.fromEntries(
              Object.entries(values).filter(
                ([key]) => key in patch || (key === "unread" && "status" in patch),
              ),
            ) as Patch;
            change.current({ ids: [id], patch: earlier }).catch(() => {});
          }
        };
        pushUndo(step, revert);
        toast(message, {
          id: "thread-action",
          duration: 8000,
          action: { label: "Undo", onClick: revert },
        });
      })
      // onError has already put the lists back and said so.
      .catch(() => onUndo?.());
  }, []);
}
