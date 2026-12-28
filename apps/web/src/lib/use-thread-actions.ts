import { type InfiniteData, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { type ThreadPage, type ThreadRow, useTRPC } from "./trpc";

export type Patch = Partial<
  Pick<ThreadRow, "status" | "unread" | "starred" | "snoozedUntil" | "lane" | "labels">
>;
type Pages = InfiniteData<ThreadPage>;

let undoLast: (() => void) | null = null;
export const undo = () => undoLast?.();

/** Changes threads on screen at once, saves in the background, and offers Undo. */
export function useThreadActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { mutate } = useMutation(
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
        for (const id of ids)
          queryClient.invalidateQueries({ queryKey: trpc.thread.queryKey({ id }) });
      },
    }),
  );
  const mutateRef = useRef(mutate);
  mutateRef.current = mutate;

  return useCallback((ids: string[], patch: Patch, message?: string) => {
    if (!ids.length) return;
    mutateRef.current(
      { ids, patch },
      {
        onSuccess: (before) => {
          if (!message || !before.length) return;
          const revert = () => {
            undoLast = null;
            toast.dismiss("thread-action");
            for (const { id, ...values } of before) {
              const earlier = Object.fromEntries(
                Object.entries(values).filter(([key]) => key in patch),
              ) as Patch;
              mutateRef.current({ ids: [id], patch: earlier });
            }
          };
          undoLast = revert;
          toast(message, {
            id: "thread-action",
            duration: 8000,
            action: { label: "Undo", onClick: revert },
          });
        },
      },
    );
  }, []);
}
