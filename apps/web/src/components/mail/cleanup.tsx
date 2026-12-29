import { Check } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { toast } from "sonner";
import { plural, recently } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC, useTRPCClient } from "@/lib/trpc";
import { useThreadActions } from "@/lib/use-thread-actions";
import { Options } from "./controls";
import { Side, useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { ListSkeleton } from "./thread-list";

type Old = "done" | "trash" | "keep";
const olds = [
  ["done", "Mark it done"],
  ["trash", "Trash it"],
  ["keep", "Leave it"],
] as const;

/** Everyone who writes again and again, to leave many of them at once. */
export function Cleanup() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const act = useThreadActions();
  const { scope } = useDesk();
  const list = useQuery(trpc.newsletters.queryOptions(scope));
  const left = useQuery(
    trpc.leftNewsletters.queryOptions(undefined, {
      refetchInterval: (query) =>
        query.state.data?.some((l) => l.state === "waiting" || l.state === "failed") ? 4000 : false,
    }),
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [old, setOld] = useState<Old>("done");
  const senders = list.data ?? [];
  const keyOf = (s: { address: string; mailboxId: string }) => `${s.mailboxId} ${s.address}`;
  const chosen = senders.filter((s) => picked.has(keyOf(s)));
  const unread = senders.filter((s) => s.conversations > 1 && s.unread === s.conversations);
  const refresh = () => {
    for (const key of [
      trpc.newsletters.pathKey(),
      trpc.leftNewsletters.pathKey(),
      trpc.threads.pathKey(),
      trpc.counts.pathKey(),
      trpc.today.pathKey(),
    ])
      queryClient.invalidateQueries({ queryKey: key });
  };
  const leave = useMutation({
    mutationFn: () =>
      client.leaveNewsletters.mutate({
        senders: chosen.map(({ address, mailboxId, name }) => ({ address, mailboxId, name })),
        old,
      }),
    onSuccess: ({ left, moved }) => {
      setPicked(new Set());
      refresh();
      toast(
        `Asking ${plural(left, "sender")} to stop${moved.length ? `, and ${plural(moved.length, "conversation")} moved` : ""}`,
        {
          duration: 10_000,
          ...(moved.length > 0 && {
            action: {
              label: "Bring the mail back",
              onClick: () => {
                for (const status of ["inbox", "done"] as const) {
                  const ids = moved.filter((m) => m.status === status).map((m) => m.id);
                  for (let i = 0; i < ids.length; i += 200)
                    act(ids.slice(i, i + 200), { status }, "Brought back");
                }
              },
            },
          }),
        },
      );
    },
    onError: (error) => toast(error.message),
  });
  const block = useMutation(
    trpc.screener.decide.mutationOptions({
      onSuccess: () => {
        toast("Blocked. Their mail goes to the trash from now on.");
        refresh();
      },
      onError: (error) => toast(error.message),
    }),
  );
  const toggle = (key: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  if (list.isPending) return <ListSkeleton />;
  const gone = left.data ?? [];
  const byHand = gone.filter((l) => l.state === "page");
  const still = gone.filter((l) => l.state === "asked" && l.since > 0);
  return (
    <div className="h-full overflow-y-auto">
      <div className="column pt-8 pb-20">
        <h1 className="flare text-3xl">Clean up</h1>
        <p className="mt-2 max-w-[60ch] text-lg text-pretty text-soft">
          {senders.length
            ? `${plural(senders.length, "sender")} of newsletters and offers, the busiest first. Pick the ones you don't want any more.`
            : "Nobody sends you newsletters or offers right now."}
        </p>
        {byHand.length > 0 && (
          <Group title="These need one more click from you">
            {byHand.map((l) => (
              <li
                key={l.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2.5"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{l.name || l.address}</span>
                {l.url && /^https:/.test(l.url) && (
                  <a
                    className="btn btn-line"
                    href={l.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open their page
                  </a>
                )}
                <BlockButton
                  busy={block.isPending}
                  onBlock={() => block.mutate({ who: [l.address], name: l.name, allow: false })}
                />
              </li>
            ))}
          </Group>
        )}
        {still.length > 0 && (
          <Group title="Asked to stop, and still writing">
            {still.map((l) => (
              <li key={l.id} className="flex items-center gap-3 border-b py-2.5">
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{l.name || l.address}</span>{" "}
                  <span className="text-soft">{plural(l.since, "email")} since</span>
                </span>
                <BlockButton
                  busy={block.isPending}
                  onBlock={() => block.mutate({ who: [l.address], name: l.name, allow: false })}
                />
              </li>
            ))}
          </Group>
        )}
        {unread.length > 1 && (
          <button
            type="button"
            className="btn btn-line mt-5"
            onClick={() => setPicked(new Set(unread.map(keyOf)))}
          >
            Pick the {unread.length} you never read
          </button>
        )}
        {senders.length > 0 && (
          <ul className="mt-4 border-t">
            {senders.map((s) => {
              const key = keyOf(s);
              const on = picked.has(key);
              return (
                <li key={key} className="border-b">
                  <div
                    className={clsx(
                      "-mx-3 flex items-center gap-3 rounded-md px-3",
                      on ? "bg-hover" : "hover:bg-hover",
                    )}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 py-3">
                      <input
                        type="checkbox"
                        className="peer sr-only"
                        checked={on}
                        onChange={() => toggle(key)}
                      />
                      <span className="grid size-4.5 shrink-0 place-items-center rounded-sm border border-soft peer-checked:border-go peer-checked:bg-go peer-checked:text-on-go peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink">
                        {on && <Check size={12} weight="bold" aria-hidden="true" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="min-w-0 truncate text-lg font-semibold">
                            {s.name || s.address}
                          </span>
                          <MailboxTag id={s.mailboxId} className="shrink-0" />
                        </span>
                        <span className="block truncate text-soft">
                          {plural(s.mails, "email")}
                          {s.recent > 0 && `, ${s.recent} this month`}
                          {s.conversations > 1 &&
                            (s.unread === s.conversations
                              ? ". You read none of them"
                              : `. You read ${s.conversations - s.unread} of ${s.conversations}`)}
                        </span>
                      </span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-text shrink-0 px-2 text-sm max-wide:hidden"
                      title={s.subject}
                      onClick={() => go("rest", s.threadId)}
                    >
                      Latest, {recently(s.last)}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <Side>
        <div
          className={clsx(
            "grid justify-items-start gap-4 px-5 pt-4 pb-4 wide:flex-1 wide:content-start wide:px-10 wide:pt-14",
            // On a phone your side is only there when there is something to say yes to.
            !chosen.length && "max-wide:hidden",
          )}
        >
          {chosen.length ? (
            <>
              <h2 className="flare text-2xl">Leave {plural(chosen.length, "sender")}</h2>
              <div className="grid gap-2">
                <p className="text-soft">And the mail they already sent you</p>
                <Options label="Their old mail" options={olds} value={old} onChange={setOld} />
              </div>
              <button
                type="button"
                className="btn btn-go h-11 px-5 text-lg"
                disabled={leave.isPending}
                onClick={() => leave.mutate()}
              >
                {leave.isPending ? "One moment" : "Leave them"}
              </button>
              <p className="text-pretty text-soft max-wide:hidden">
                Each one is asked to stop in the way it offers. Where only a web page can do it, you
                get the link here.
              </p>
            </>
          ) : gone.length ? (
            <div className="w-full max-wide:hidden">
              <h2 className="flare mb-3 text-2xl">Left so far</h2>
              <ul className="grid gap-2">
                {gone.slice(0, 40).map((l) => (
                  <li key={l.id} className="flex items-baseline gap-3">
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {l.name || l.address}
                    </span>
                    <span className="shrink-0 text-sm text-soft">
                      {l.state === "asked"
                        ? `Asked ${recently(l.at)}`
                        : l.state === "page"
                          ? "Needs you"
                          : l.state === "waiting"
                            ? "Asking"
                            : "Did not work"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-lg text-pretty text-soft max-wide:hidden">
              Tick the senders you are done with. Nothing happens before you say so here.
            </p>
          )}
        </div>
      </Side>
    </div>
  );
}

const Group = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="mt-7">
    <h2 className="mb-1 text-lg font-semibold">{title}</h2>
    <ul className="border-t">{children}</ul>
  </section>
);
const BlockButton = ({ busy, onBlock }: { busy: boolean; onBlock: () => void }) => (
  <button type="button" className="btn btn-text" disabled={busy} onClick={onBlock}>
    Block
  </button>
);
