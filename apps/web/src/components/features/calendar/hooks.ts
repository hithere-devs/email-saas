import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { type Person, useTRPC, useTRPCClient } from "@/lib/trpc";
import { useFeature, useIsOn } from "@/lib/use-features";
import { useDesk } from "../../mail/desk";

export const useCalendarOn = () => useIsOn("calendar");

/** The calendars with their colours, for everything that shows events. */
export function useSources() {
  const trpc = useTRPC();
  return useQuery(
    trpc.calendar.sources.queryOptions(undefined, {
      refetchInterval: (query) =>
        // Right after connecting, the first events are still on their way.
        query.state.data?.sources.some((s) => !s.syncedAt) ? 2000 : 60_000,
    }),
  );
}
export function useCalendars() {
  const { data } = useSources();
  const all = data?.sources.flatMap((s) => s.calendars.map((c) => ({ ...c, kind: s.kind }))) ?? [];
  return {
    all,
    /** Undefined until it is known, so nobody is told to add one that is there. */
    any: data ? all.length > 0 : undefined,
    writable: all.filter((c) => c.canWrite),
    colorOf: (id: string) => all.find((c) => c.id === id)?.color ?? "stone",
    nameOf: (id: string) => all.find((c) => c.id === id)?.name ?? "",
  };
}
export const useCalendarSettings = () => useFeature("calendar").feature?.settings;

/** Asks again for everything about calendars, and for mail that shows them. */
export function useRefreshCalendar() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useCallback(() => {
    for (const queryKey of [
      trpc.calendar.pathKey(),
      trpc.today.pathKey(),
      trpc.threads.pathKey(),
      trpc.thread.pathKey(),
      trpc.counts.pathKey(),
    ])
      queryClient.invalidateQueries({ queryKey });
  }, [queryClient, trpc]);
}

type Told = { mail: { id: string; to: Person[]; sendAt: Date } | null };
/** Changes to the calendar. Mail that goes out because of them can be taken back like any other. */
export function useCalendarActions() {
  const trpc = useTRPC();
  const { announce } = useDesk();
  const refresh = useRefreshCalendar();
  const done = ({ mail }: Told) => {
    if (mail) announce(mail);
    refresh();
  };
  const failed = (error: { message: string }) => toast(error.message, { duration: 8000 });
  return {
    create: useMutation(trpc.calendar.create.mutationOptions({ onSuccess: done })),
    change: useMutation(trpc.calendar.change.mutationOptions({ onSuccess: done })),
    remove: useMutation(trpc.calendar.remove.mutationOptions({ onSuccess: done, onError: failed })),
    answer: useMutation(trpc.calendar.answer.mutationOptions({ onSuccess: done, onError: failed })),
    answerInvitation: useMutation(
      trpc.calendar.answerInvitation.mutationOptions({ onSuccess: done, onError: failed }),
    ),
    propose: useMutation(trpc.calendar.propose.mutationOptions({ onSuccess: done })),
    addFromMail: useMutation(
      trpc.calendar.addFromMail.mutationOptions({ onSuccess: refresh, onError: failed }),
    ),
    release: useMutation(
      trpc.calendar.release.mutationOptions({ onSuccess: refresh, onError: failed }),
    ),
  };
}

/**
 * Looks at the calendar once more right before a mail leaves. Returns what to say when an offered
 * time has been taken, once. Sending again after that sends it anyway.
 */
export function useOfferCheck(about: { threadId?: string; draftId?: string }) {
  const client = useTRPCClient();
  const on = useCalendarOn();
  const said = useRef<string | null>(null);
  const check = async (text: string): Promise<string | null> => {
    if (said.current === text) return null;
    const taken = await client.calendar.taken.mutate({ ...about, text }).catch(() => []);
    if (!taken.length) return null;
    said.current = text;
    return `${taken.join(" and ")} ${taken.length === 1 ? "is" : "are"} not free any more. Change it, or send again to send it anyway.`;
  };
  return { on, check };
}
