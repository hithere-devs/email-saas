import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { recently } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { MoreChoices, Setting } from "../../mail/controls";
import { Group, MailboxesField, Ways } from "../fields";

export const appWays = [
  ["read", "Look", "Search and read your mail."],
  ["draft", "Look and write drafts", "Drafts wait here, and only you can send them."],
  ["file", "Also file mail", "Mark done, star and label too. You can undo all of it here."],
] as const;

export function AppsSettings() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { feature, set } = useFeature("apps");
  const { data } = useQuery(trpc.apps.overview.queryOptions());
  const disconnect = useMutation(
    trpc.apps.disconnect.mutationOptions({
      onSuccess: () => toast("Disconnected. It can't see your mail any more."),
      onError: (error) => toast(error.message),
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.apps.pathKey() }),
    }),
  );
  if (!feature) return null;
  const s = feature.settings;
  const copy = async () => {
    await navigator.clipboard.writeText(data?.address ?? "");
    toast("Address copied");
  };
  return (
    <>
      <Group
        title="Connect one"
        text="In Claude, open Settings, then Connectors, and add a custom connector. In ChatGPT, look for connectors in its settings. Paste this address there. You sign in here and say yes."
      >
        {data && !data.possible ? (
          <p className="max-w-[62ch] font-medium text-pretty text-ember">
            This server needs an address with https before other apps can sign in safely.
          </p>
        ) : (
          <p className="flex flex-wrap items-center gap-2">
            <code className="rounded-md bg-hover px-3 py-2 text-lg break-all">{data?.address}</code>
            <button type="button" className="btn btn-line" onClick={copy}>
              Copy it
            </button>
          </p>
        )}
        {data?.address.includes("localhost") && (
          <p className="mt-2.5 max-w-[62ch] text-pretty text-soft">
            This one only works for apps on this computer, like Claude Code. Claude on the web needs
            a server that it can reach.
          </p>
        )}
      </Group>
      <Group title="Connected apps">
        {data?.apps.length ? (
          <ul className="border-t">
            {data.apps.map((app) => (
              <li key={app.clientId} className="flex items-center gap-4 border-b py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-lg font-semibold">
                    {app.name || app.host || "An app"}
                  </span>
                  <span className="block truncate text-soft">
                    {app.host && `${app.host}, `}connected {recently(app.since)}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-line"
                  disabled={disconnect.isPending}
                  onClick={() => disconnect.mutate({ clientId: app.clientId })}
                >
                  Disconnect
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-soft">None yet.</p>
        )}
      </Group>
      <Group title="What they may do" text="For all of them. No app can ever send or delete.">
        <Ways
          label="What they may do"
          ways={appWays}
          value={s.may}
          onChange={(may) => set({ may })}
        />
      </Group>
      <MoreChoices>
        <Setting title="Mailboxes they can see" below>
          <MailboxesField
            label="Mailboxes they can see"
            value={s.mailboxIds}
            onChange={(mailboxIds) => set({ mailboxIds })}
          />
        </Setting>
        {Boolean(data?.uses.length) && (
          <Group title="What they did">
            <ul className="grid gap-1.5">
              {data?.uses.map((use) => (
                <li key={use.id} className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1 truncate">{use.what}</span>
                  <span className="shrink-0 text-sm text-soft">{recently(use.at)}</span>
                </li>
              ))}
            </ul>
          </Group>
        )}
      </MoreChoices>
    </>
  );
}
