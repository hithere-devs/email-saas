import type { AppRouter } from "@hithere/server/router";
import { useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useTRPC } from "@/lib/trpc";

export type Health = inferRouterOutputs<AppRouter>["health"]["overview"][number];
export type Check = Health["checks"][number];

export function useRefreshHealth() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: trpc.health.pathKey() });
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
  };
}
