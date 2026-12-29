import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { type Mailbox, useTRPC, useTRPCClient } from "./trpc";

export type MailboxPatch = Partial<
  Pick<
    Mailbox,
    | "label"
    | "color"
    | "inCombined"
    | "archiveOnDone"
    | "autopilotOn"
    | "followUpDays"
    | "style"
    | "about"
    | "signature"
  > & { importDays: 0 | 90 | 365 | 1095 }
>;

/** Changes one mailbox, or several to the same thing. The screen changes at once. */
export function useUpdateMailbox() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const queryKey = trpc.mailboxes.queryKey();
  return useMutation({
    mutationFn: async ({ ids, patch }: { ids: string[]; patch: MailboxPatch }) => {
      await Promise.all(ids.map((id) => client.updateMailbox.mutate({ id, ...patch })));
    },
    onMutate: async ({ ids, patch }) => {
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData(queryKey);
      queryClient.setQueryData(queryKey, (boxes) =>
        boxes?.map((box) => (ids.includes(box.id) ? { ...box, ...patch } : box)),
      );
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(queryKey, context.before);
      toast("That change was not saved. Check your connection and try again.");
    },
    onSettled: (_data, _error, { patch }) => {
      queryClient.invalidateQueries({ queryKey });
      // What is on screen depends on these two.
      if (patch.inCombined === undefined && patch.autopilotOn === undefined) return;
      for (const key of [
        trpc.today.pathKey(),
        trpc.counts.pathKey(),
        trpc.threads.pathKey(),
        trpc.autopilot.pathKey(),
      ])
        queryClient.invalidateQueries({ queryKey: key });
    },
  });
}
