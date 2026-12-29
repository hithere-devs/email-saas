import { Check, X } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { startOfDay } from "date-fns";
import { useState } from "react";
import { toast } from "sonner";
import { deadline, isPressing, plural, recently } from "@/lib/format";
import { go } from "@/lib/routes";
import { type PromiseRow, useTRPC } from "@/lib/trpc";
import { Side, useDesk } from "../../mail/desk";
import { MailboxTag } from "../../mail/mailbox";
import { ListSkeleton } from "../../mail/thread-list";

export function usePromises() {
  const trpc = useTRPC();
  const { scope } = useDesk();
  return useQuery(trpc.promises.list.queryOptions(scope, { refetchInterval: 60_000 }));
}
export function useChangePromise() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const key = trpc.promises.list.pathKey();
  return useMutation(
    trpc.promises.change.mutationOptions({
      onMutate: async ({ id, ...patch }) => {
        await queryClient.cancelQueries({ queryKey: key });
        queryClient.setQueriesData<PromiseRow[]>({ queryKey: key }, (rows) =>
          rows?.map((row) => (row.id === id ? { ...row, ...patch } : row)),
        );
      },
      onError: (error) => void toast(error.message),
      onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
    }),
  );
}

/** What everyone said they would do: you on top, the others below. */
export function PromisesPage() {
  const { data, isPending } = usePromises();
  const change = useChangePromise();
  if (isPending) return <ListSkeleton />;
  const open = data?.filter((p) => p.state === "open") ?? [];
  const mine = open.filter((p) => p.mine);
  const theirs = open.filter((p) => !p.mine);
  const closed = data?.filter((p) => p.state !== "open") ?? [];
  const set = (row: PromiseRow, state: "kept" | "dropped") => {
    change.mutate({ id: row.id, state });
    toast(state === "kept" ? "Done, off the list" : "Off the list", {
      action: { label: "Undo", onClick: () => change.mutate({ id: row.id, state: "open" }) },
    });
  };
  return (
    <div className="h-full overflow-y-auto">
      <div className="column pt-8 pb-20">
        <h1 className="flare text-3xl">
          {mine.length
            ? `You owe ${plural(new Set(mine.map((p) => p.address)).size, "person", "people")} something`
            : "You owe nobody anything"}
        </h1>
        {!open.length && (
          <p className="mt-3 max-w-[58ch] text-lg text-pretty text-soft">
            When you write "I'll send it on Friday", or someone writes it to you, it shows up here.
            It looks at mail from the last two weeks, and at everything new.
          </p>
        )}
        <List title="You said you would" rows={mine} onSet={set} />
        <List title="They said they would" rows={theirs} onSet={set} />
      </div>
      <Side>
        <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-14 pb-6 max-wide:hidden">
          {closed.length > 0 ? (
            <>
              <h2 className="flare mb-3 text-2xl">Off the list</h2>
              <ul className="grid gap-3">
                {closed.slice(0, 30).map((p) => (
                  <li key={p.id} className="flex items-baseline gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{p.what}</span>
                      <span className="text-sm text-soft">
                        {p.mine ? "To " : ""}
                        {p.name || p.address}
                        {p.closedBy === "model" && ". A later email said so"}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-text px-2 text-sm"
                      onClick={() => change.mutate({ id: p.id, state: "open" })}
                    >
                      Put back
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-lg text-pretty text-soft">
              What was kept moves here. Most of it does so by itself, when a later email shows it.
            </p>
          )}
        </div>
      </Side>
    </div>
  );
}

function List({
  title,
  rows,
  onSet,
}: {
  title: string;
  rows: PromiseRow[];
  onSet: (row: PromiseRow, state: "kept" | "dropped") => void;
}) {
  if (!rows.length) return null;
  return (
    <section className="mt-9">
      <h2 className="border-b pb-1.5 text-sm text-soft">{title}</h2>
      <ul>
        {rows.map((p) => (
          <PromiseLine key={p.id} row={p} onSet={onSet} />
        ))}
      </ul>
    </section>
  );
}

export function PromiseLine({
  row: p,
  onSet,
}: {
  row: PromiseRow;
  onSet: (row: PromiseRow, state: "kept" | "dropped") => void;
}) {
  const [words, setWords] = useState(false);
  const late = p.dueAt && p.dueAt < startOfDay(new Date());
  return (
    <li className="group flex items-start gap-3 border-b py-3.5">
      <button
        type="button"
        className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-sm border border-soft text-transparent hover:border-go hover:text-go"
        aria-label={`Done: ${p.what}`}
        title="Done"
        onClick={() => onSet(p, "kept")}
      >
        <Check size={13} weight="bold" />
      </button>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          className="block max-w-full rounded-sm text-left text-lg leading-snug font-semibold text-pretty hover:underline"
          onClick={() => go("waiting", p.threadId)}
        >
          {p.what}
        </button>
        <p className="mt-0.5 text-soft">
          {p.mine ? "To " : ""}
          <span className="font-medium text-ink">{p.name || p.address}</span>, said{" "}
          {recently(p.saidAt)}
          {p.quote && (
            <>
              .{" "}
              <button type="button" className="link" onClick={() => setWords(!words)}>
                {words ? "Hide the words" : "The words"}
              </button>
            </>
          )}
          <MailboxTag id={p.mailboxId} className="ml-2" />
        </p>
        {p.dueAt && (
          <p
            className={clsx(
              "mt-0.5 wide:hidden",
              late || (p.mine && isPressing(p.dueAt)) ? "font-semibold text-ember" : "text-soft",
            )}
          >
            {deadline(p.dueAt)}
          </p>
        )}
        {words && <p className="mt-1.5 border-l-2 pl-3 text-pretty">{p.quote}</p>}
      </div>
      {p.dueAt && (
        <span
          className={clsx(
            "shrink-0 pt-0.5 max-wide:hidden",
            late || (p.mine && isPressing(p.dueAt)) ? "font-semibold text-ember" : "text-soft",
          )}
        >
          {deadline(p.dueAt)}
        </span>
      )}
      <button
        type="button"
        className="btn-icon -my-1"
        aria-label={`Not needed any more: ${p.what}`}
        title="Not needed any more"
        onClick={() => onSet(p, "dropped")}
      >
        <X size={14} />
      </button>
    </li>
  );
}
