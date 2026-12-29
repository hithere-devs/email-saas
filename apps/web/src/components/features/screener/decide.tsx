import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTRPC } from "@/lib/trpc";

/** Lets people in or keeps them out, and refreshes everything that shows their mail. */
export function useDecide() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useMutation(
    trpc.screener.decide.mutationOptions({
      onError: (error) => void toast(error.message),
      onSettled: () => {
        for (const key of [
          trpc.screener.pathKey(),
          trpc.folders.pathKey(),
          trpc.threads.pathKey(),
          trpc.thread.pathKey(),
          trpc.counts.pathKey(),
          trpc.today.pathKey(),
          trpc.newsletters.pathKey(),
        ])
          queryClient.invalidateQueries({ queryKey: key });
      },
    }),
  );
}
