import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { recently } from "./format";
import { type Mailbox, type TeamClash, useTRPC, useTRPCClient } from "./trpc";
import { useIsOn } from "./use-features";

/** What someone may do with a mailbox, from least to most. */
const rights = ["read", "answer", "manage", "own"] as const;
export type Right = Mailbox["right"];
export const may = (box: Pick<Mailbox, "right"> | undefined | null, right: Right) =>
  Boolean(box) && rights.indexOf((box as Mailbox).right) >= rights.indexOf(right);

export const roleNames = {
  own: "Owner",
  manage: "Can manage",
  answer: "Can answer",
  read: "Can read",
} as const;

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");

/** The people of shared mailboxes by ID. Empty while the feature is off. */
export function useTeamNames() {
  const trpc = useTRPC();
  const on = useIsOn("team");
  const { data } = useQuery(
    trpc.team.names.queryOptions(undefined, { enabled: on, staleTime: 60_000 }),
  );
  return data ?? [];
}

/** Everything that shows shared mail asks again. */
export function useRefreshTeam() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useCallback(() => {
    for (const queryKey of [
      trpc.team.pathKey(),
      trpc.threads.pathKey(),
      trpc.thread.pathKey(),
      trpc.today.pathKey(),
      trpc.counts.pathKey(),
      trpc.outgoing.pathKey(),
    ])
      queryClient.invalidateQueries({ queryKey });
  }, [queryClient, trpc]);
}

type Doing = "reading" | "answering";
const EVERY = 15_000;
/** Reading and answering can be said from two parts of the screen. Answering counts for more. */
const here = new Map<string, Record<Doing, number>>();

/** Lets the others see that a conversation is open here, or that an answer is being written. */
export function usePresence(threadId: string, doing: Doing, on: boolean) {
  const client = useTRPCClient();
  useEffect(() => {
    if (!on) return;
    const now = here.get(threadId) ?? { reading: 0, answering: 0 };
    here.set(threadId, now);
    const say = () => {
      // Someone with the page in the background is not there.
      const shown = document.visibilityState === "visible";
      const what = now.answering ? "answering" : now.reading && shown ? "reading" : null;
      client.team.present.mutate({ threadId, doing: what }).catch(() => {});
    };
    now[doing]++;
    say();
    const timer = setInterval(say, EVERY);
    return () => {
      now[doing]--;
      clearInterval(timer);
      say();
    };
  }, [client, threadId, doing, on]);
}

export function clashText({ name, doing, at }: NonNullable<TeamClash>) {
  if (doing === "answering") return `${name} is writing an answer right now.`;
  if (doing === "held") return `${name} has written an answer that waits for a yes.`;
  return `${name} answered this ${recently(at)}.`;
}

/**
 * Looks whether someone else is busy with a conversation, right before an answer leaves. `check`
 * goes on by itself when nobody is, and otherwise keeps the answer until the person decides.
 */
export function useClash(threadId: string | null, shared: boolean) {
  const client = useTRPCClient();
  const [found, setFound] = useState<{ clash: NonNullable<TeamClash>; go: () => void } | null>(
    null,
  );
  const check = (go: () => void) => {
    if (!threadId || !shared) return go();
    setFound(null);
    client.team.clash.query({ threadId }).then(
      (clash) => (clash ? setFound({ clash, go }) : go()),
      // Not knowing is no reason to hold mail back. Sending says so itself when it fails.
      go,
    );
  };
  return {
    check,
    clash: found?.clash ?? null,
    anyway: () => {
      const go = found?.go;
      setFound(null);
      go?.();
    },
    drop: () => setFound(null),
  };
}

/** Said instead of "Sending", when a second person has to agree first. */
export const sayHeld = () =>
  toast("Someone else has to say yes before this leaves. You find it in Drafts.", {
    duration: 8000,
  });
