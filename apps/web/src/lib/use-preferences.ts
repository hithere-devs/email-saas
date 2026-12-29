import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type Preferences, useTRPC } from "./trpc";

/** What a new account starts with, and what applies until the real choices have loaded. */
const start: Preferences = {
  undoSeconds: 10,
  defaultMailboxId: null,
  trackByDefault: false,
  tellOpens: true,
  remoteImages: "ask",
  afterFinish: "next",
  timeZone: "",
  agentAsks: "sending",
  sendPerDay: 100,
  sendFromHour: 9,
  sendToHour: 18,
  sendWeekends: false,
  agentChecks: true,
  agentTokens: 2_000_000,
  learnEdits: true,
};

export function usePreferences() {
  const trpc = useTRPC();
  return useQuery(trpc.preferences.queryOptions(undefined, { staleTime: 60_000 })).data ?? start;
}

/** Saves choices as they are made. The screen changes at once and goes back if saving fails. */
export function useUpdatePreferences() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const queryKey = trpc.preferences.queryKey();
  return useMutation(
    trpc.updatePreferences.mutationOptions({
      onMutate: async (patch) => {
        await queryClient.cancelQueries({ queryKey });
        const before = queryClient.getQueryData(queryKey);
        queryClient.setQueryData(queryKey, { ...start, ...before, ...patch });
        return { before };
      },
      onError: (_error, _patch, context) => {
        if (context?.before) queryClient.setQueryData(queryKey, context.before);
        toast("That choice was not saved. Check your connection and try again.");
      },
      onSettled: () => queryClient.invalidateQueries({ queryKey }),
    }),
  );
}
