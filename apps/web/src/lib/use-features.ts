import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { FeatureName } from "./features";
import { type Features, useTRPC } from "./trpc";

/** Every feature with its settings. Undefined until they have loaded. */
export function useFeatures() {
  const trpc = useTRPC();
  return useQuery(trpc.features.queryOptions(undefined, { staleTime: 60_000 })).data;
}

/** True only when it is turned on, so a feature that is off leaves nothing on the screen. */
export const useIsOn = (name: FeatureName) => useFeatures()?.[name].on ?? false;

type Change<N extends FeatureName> = {
  name: N;
  on?: boolean;
  settings?: Partial<Features[N]["settings"]>;
};

/** Saves choices as they are made. The screen changes at once and goes back if saving fails. */
export function useUpdateFeature() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const queryKey = trpc.features.queryKey();
  const { mutate } = useMutation(
    trpc.updateFeature.mutationOptions({
      onMutate: async ({ name, on, settings }) => {
        await queryClient.cancelQueries({ queryKey });
        const before = queryClient.getQueryData(queryKey);
        if (before) {
          const now = before[name];
          const next = { on: on ?? now.on, settings: { ...now.settings, ...settings } };
          queryClient.setQueryData(queryKey, { ...before, [name]: next } as Features);
        }
        return { before };
      },
      onError: (error, _change, context) => {
        if (context?.before) queryClient.setQueryData(queryKey, context.before);
        toast(
          error.data?.code === "BAD_REQUEST"
            ? error.message
            : "That choice was not saved. Check your connection and try again.",
        );
      },
      // What a feature shows depends on its settings, so everything is asked for again.
      onSettled: () => queryClient.invalidateQueries(),
    }),
  );
  return <N extends FeatureName>(change: Change<N>) => mutate(change);
}

/** One feature for its settings page: how it is set up, and a way to change that. */
export function useFeature<N extends FeatureName>(name: N) {
  const feature = useFeatures()?.[name];
  const update = useUpdateFeature();
  return {
    feature: feature as Features[N] | undefined,
    set: (settings: Partial<Features[N]["settings"]>) => update({ name, settings }),
    turn: (on: boolean) => update({ name, on }),
  };
}
