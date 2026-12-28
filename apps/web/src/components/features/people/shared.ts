import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { withSignature } from "@/lib/signature";
import { useTRPC, type useTRPCClient } from "@/lib/trpc";
import { useIsOn } from "@/lib/use-features";
import { usePreferences } from "@/lib/use-preferences";
import { useDesk } from "../../mail/desk";

export type Client = ReturnType<typeof useTRPCClient>["people"];
export type PersonData = Awaited<ReturnType<Client["get"]["query"]>>;
export type PersonRow = Awaited<ReturnType<Client["list"]["query"]>>["people"][number];

const wide = () => window.matchMedia("(width >= 56rem)");
/** Both sides are next to each other. Follows the window, so turning a tablet works. */
export const useWide = () =>
  useSyncExternalStore(
    (changed) => {
      const query = wide();
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => wide().matches,
  );

/** Every change to a person: saves it, then shows it everywhere. */
export function usePeopleActions() {
  const trpc = useTRPC();
  const { people } = trpc;
  const queryClient = useQueryClient();
  const saved = {
    onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.people.pathKey() }),
  };
  const failed = {
    ...saved,
    onError: (error: { message: string; data?: { code?: string } | null }) =>
      void toast(
        error.data?.code === "BAD_REQUEST" ? error.message : "That was not saved. Try again.",
      ),
  };
  return {
    update: useMutation(people.update.mutationOptions(failed)),
    later: useMutation(people.later.mutationOptions(failed)),
    addNote: useMutation(people.addNote.mutationOptions(failed)),
    changeNote: useMutation(people.changeNote.mutationOptions(failed)),
    join: useMutation(people.join.mutationOptions(failed)),
    apart: useMutation(people.apart.mutationOptions(failed)),
    split: useMutation(people.split.mutationOptions(failed)),
    writeAbout: useMutation(people.writeAbout.mutationOptions(saved)),
    forgetAbout: useMutation(people.forgetAbout.mutationOptions(failed)),
  };
}

/** Opens a new letter to someone, or a task about them. */
export function useContactThem() {
  const { open, sender, agent } = useDesk();
  const { trackByDefault } = usePreferences();
  return {
    write: (person: { name: string; address: string }) =>
      open({
        kind: "write",
        draft: {
          id: crypto.randomUUID(),
          mailboxId: sender.id,
          threadId: null,
          to: [{ name: person.name.includes("@") ? "" : person.name, address: person.address }],
          cc: [],
          bcc: [],
          subject: "",
          html: withSignature("", sender.signature),
          track: trackByDefault,
          files: [],
        },
      }),
    task: agent
      ? (person: { name: string; address: string }) =>
          open({ kind: "tell", text: `About ${person.name} (${person.address}): ` })
      : null,
  };
}

/** Other features that have something to say about a person. */
export const useNeighbours = () => ({
  followups: useIsOn("followups"),
  calendar: useIsOn("calendar"),
});

/** "about 5 hours", "2 days" */
export function howLong(hours: number) {
  if (hours < 1) return "less than an hour";
  if (hours < 36) return `about ${Math.round(hours)} hour${Math.round(hours) === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return days < 14 ? `about ${days} days` : `about ${Math.round(days / 7)} weeks`;
}
