import type { AppRouter } from "@hithere/server/router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { toast } from "sonner";
import { plural } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useIsOn } from "@/lib/use-features";
import { useDesk } from "../../mail/desk";

type Outputs = inferRouterOutputs<AppRouter>["followups"];
export type FollowUps = Outputs["list"];
export type FollowUpRow = FollowUps["waiting"][number];
export type Plan = Outputs["plans"][number];

export function usePlans() {
  const trpc = useTRPC();
  const on = useIsOn("followups");
  return useQuery(trpc.followups.plans.queryOptions(undefined, { enabled: on, staleTime: 60_000 }))
    .data;
}

/** Everything that can be done with a follow-up, from wherever it is on screen. */
export function useFollowUpActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { announce } = useDesk();
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: trpc.followups.pathKey() });
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
  };
  const shared = {
    onSettled: refresh,
    onError: (error: { message: string }) => void toast(error.message),
  };
  const send = useMutation(
    trpc.followups.send.mutationOptions({ ...shared, onSuccess: (sent) => announce(sent) }),
  );
  const skip = useMutation(trpc.followups.skip.mutationOptions(shared));
  const stop = useMutation(
    trpc.followups.stop.mutationOptions({
      ...shared,
      onSuccess: ({ stopped }) => {
        toast(
          stopped === 1 ? "No more follow-ups there" : `Stopped ${plural(stopped, "follow-up")}`,
        );
      },
    }),
  );
  const change = useMutation(trpc.followups.change.mutationOptions(shared));
  const start = useMutation(trpc.followups.start.mutationOptions(shared));
  return { send, skip, stop, change, start, refresh };
}
