import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cleanPlain } from "@/lib/clean-html";
import { coming, fileSize, peopleNames, personName, planTime, shortTime } from "@/lib/format";
import { isScheduled } from "@/lib/send-later";
import { type Outgoing, useTRPC, useTRPCClient } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { Act, Acts } from "./answer";
import type { Draft } from "./composer";
import { Side, useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { LaterMenu } from "./send-button";
import { EmptyPlace, ListSkeleton } from "./thread-list";

const planned = (row: Outgoing) => row.status === "queued" && isScheduled(row.sendAt);
const editable = (row: Outgoing) => row.status === "draft" || row.status === "failed";

/** Mail that has not left yet: planned for later, on its way, or still being written. */
export function Drafts({ onOpen }: { onOpen: (draft: Draft) => void }) {
  const trpc = useTRPC();
  const { scope, view } = useDesk();
  const { data, isPending, isError, refetch } = useQuery(trpc.outgoing.queryOptions(scope));
  const [at, setAt] = useState(0);
  const [moving, setMoving] = useState(false);
  const actions = usePlanned(onOpen);

  const groups = useMemo(() => {
    const rows = data ?? [];
    const time = (row: Outgoing) => row.sendAt?.getTime() ?? 0;
    return [
      {
        name: "Planned",
        rows: rows.filter(planned).sort((a, b) => time(a) - time(b)),
      },
      { name: "Waiting for a yes", rows: rows.filter((r) => r.status === "held") },
      {
        name: "Leaving now",
        rows: rows.filter((r) => !planned(r) && !editable(r) && r.status !== "held"),
      },
      { name: "Drafts", rows: rows.filter(editable) },
    ].filter((group) => group.rows.length);
  }, [data]);
  const rows = groups.flatMap((group) => group.rows);
  const index = Math.max(0, Math.min(at, rows.length - 1));
  const current = rows[index];

  useKeys(
    view.kind === "context"
      ? {
          j: () => setAt(Math.min(rows.length - 1, index + 1)),
          ArrowDown: () => setAt(Math.min(rows.length - 1, index + 1)),
          k: () => setAt(Math.max(0, index - 1)),
          ArrowUp: () => setAt(Math.max(0, index - 1)),
          Enter: current && editable(current) && (() => onOpen(current)),
          o: current && editable(current) && (() => onOpen(current)),
          l: current && planned(current) && (() => setMoving(true)),
        }
      : {},
    1,
  );

  if (isPending) return <ListSkeleton />;
  if (isError && !data)
    return (
      <div className="grid justify-items-start gap-4 p-7">
        <h1 className="flare text-2xl">Drafts did not load</h1>
        <button type="button" className="btn btn-go" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  if (!current) return <EmptyPlace place="drafts" />;
  return (
    <div className="pt-2 pb-10 pl-2 wide:pl-4">
      {groups.map((group) => (
        <section key={group.name}>
          {(groups.length > 1 || group.name !== "Drafts") && (
            <h2 className="px-3 pt-4 pb-1 text-sm text-soft wide:pl-8">{group.name}</h2>
          )}
          <ul>
            {group.rows.map((row) => (
              <Row
                key={row.id}
                row={row}
                current={row.id === current.id}
                onPick={() => (editable(row) ? onOpen(row) : setAt(rows.indexOf(row)))}
              >
                {row.status === "held" && (
                  <span className="flex pb-3 wide:hidden">
                    <Act
                      name="Take it back"
                      disabled={actions.stop.isPending}
                      onClick={() => actions.stop.mutate(row)}
                    />
                  </span>
                )}
                {planned(row) && (
                  <span className="flex gap-1 pb-3 wide:hidden">
                    <PlannedActs row={row} actions={actions} />
                  </span>
                )}
              </Row>
            ))}
          </ul>
        </section>
      ))}
      <Side>
        <div className="flex min-h-0 flex-1 flex-col max-wide:hidden">
          <Preview key={current.id} row={current} />
          <Acts>
            {current.status === "held" ? (
              <Act
                name="Take it back"
                disabled={actions.stop.isPending}
                onClick={() => actions.stop.mutate(current)}
              />
            ) : planned(current) ? (
              <PlannedActs row={current} actions={actions} open={moving} onOpen={setMoving} keys />
            ) : (
              editable(current) && <Act name="Open" keys="O" onClick={() => onOpen(current)} />
            )}
          </Acts>
        </div>
      </Side>
    </div>
  );
}

function Row({
  row,
  current,
  onPick,
  children,
}: {
  row: Outgoing;
  current: boolean;
  onPick: () => void;
  children: React.ReactNode;
}) {
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) item.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  return (
    <li
      ref={item}
      className={clsx(
        "scroll-my-2 rounded-l-lg pr-4 pl-3 wide:pr-6 wide:pl-8",
        current
          ? "wide:field wide:pr-8 max-wide:mr-2 max-wide:rounded-lg"
          : "mr-2 rounded-lg hover:bg-hover",
      )}
    >
      <button
        type="button"
        aria-current={current || undefined}
        onClick={onPick}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 rounded-md py-3 text-left -outline-offset-2"
      >
        <span className="truncate text-lg font-semibold">{row.subject || "No subject"}</span>
        <span className={row.status === "failed" ? "font-semibold text-ember" : "text-soft"}>
          {planned(row) && row.sendAt ? (
            <span className="font-semibold text-ink">{planTime(row.sendAt)}</span>
          ) : row.status === "failed" ? (
            "Not sent"
          ) : row.status === "draft" ? (
            shortTime(row.updatedAt)
          ) : row.status === "held" ? (
            "Not sent yet"
          ) : (
            "Sending"
          )}
        </span>
        <span className="col-span-2 truncate text-soft">
          <MailboxTag id={row.mailboxId} className="mr-2" />
          {row.to.length ? `To ${peopleNames(row.to)}` : "No recipient yet"}
          {row.files.length > 0 &&
            `, ${row.files.length === 1 ? "1 file" : `${row.files.length} files`}`}
        </span>
        {row.error && <span className="col-span-2 text-ember">{row.error}</span>}
        {row.refusedWith !== null && row.status === "draft" && (
          <span className="col-span-2 text-pretty text-ember">
            Sent back to you{row.refusedWith ? `: ${row.refusedWith}` : ". Look at it again."}
          </span>
        )}
      </button>
      {children}
    </li>
  );
}

function Preview({ row }: { row: Outgoing }) {
  const html = useMemo(() => cleanPlain(row.html), [row.html]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-4">
      <p className="px-4 pb-3">
        {planned(row) && row.sendAt ? (
          <span className="font-semibold">Leaves {coming(row.sendAt)}</span>
        ) : row.status === "failed" ? (
          <span className="font-semibold text-ember">It was not sent</span>
        ) : row.status === "held" ? (
          <span className="font-semibold">Leaves when someone else says yes</span>
        ) : row.status === "draft" ? (
          <span className="text-soft">Not sent yet</span>
        ) : (
          <span className="text-soft">On its way</span>
        )}
      </p>
      <article className="sheet rounded-lg px-4 py-3.5 shadow-sheet">
        <p className="text-soft">
          To{" "}
          <span className="font-semibold text-ink">
            {[...row.to, ...row.cc].map(personName).join(", ") || "no one yet"}
          </span>
        </p>
        <p className="mt-1 text-lg font-semibold">{row.subject || "No subject"}</p>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: cleanPlain keeps bare structure only */}
        <div className="letter mt-3" dangerouslySetInnerHTML={{ __html: html }} />
        {row.files.length > 0 && (
          <ul className="mt-4 grid gap-1">
            {row.files.map((file) => (
              <li key={file.id} className="flex gap-2">
                <a className="link min-w-0 truncate" href={`/api/files/${file.id}`} download>
                  {file.name}
                </a>
                <span className="shrink-0 text-soft">{fileSize(file.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </article>
    </div>
  );
}

/** Planned mail can be moved to another time or stopped until the moment it leaves. */
function usePlanned(onOpen: (draft: Draft) => void) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
    queryClient.invalidateQueries({ queryKey: trpc.thread.pathKey() });
  };
  const move = useMutation({
    mutationFn: ({ row, sendAt }: { row: Outgoing; sendAt: Date }) =>
      client.send.mutate({ id: row.id, sendAt }),
    onSuccess: ({ sendAt }) => toast(`It now leaves ${coming(sendAt)}`),
    onError: (error) => toast(error.message),
    onSettled: refresh,
  });
  const stop = useMutation({
    mutationFn: (row: Outgoing) => client.unsend.mutate({ id: row.id }),
    onSuccess: (draft) =>
      toast("Stopped. It is a draft again.", {
        duration: 8000,
        action: { label: "Open it", onClick: () => onOpen(draft) },
      }),
    onError: (error) => toast(error.message),
    onSettled: refresh,
  });
  return { move, stop };
}

function PlannedActs({
  row,
  actions: { move, stop },
  open,
  onOpen,
  keys,
}: {
  row: Outgoing;
  actions: ReturnType<typeof usePlanned>;
  open?: boolean;
  onOpen?: (open: boolean) => void;
  keys?: boolean;
}) {
  const [own, setOwn] = useState(false);
  return (
    <>
      <LaterMenu
        open={open ?? own}
        onOpenChange={onOpen ?? setOwn}
        current={row.sendAt}
        onPick={(sendAt) => move.mutate({ row, sendAt })}
      >
        <Act name="Change the time" keys={keys ? "L" : undefined} disabled={move.isPending} />
      </LaterMenu>
      <Act name="Stop it" disabled={stop.isPending} onClick={() => stop.mutate(row)} />
    </>
  );
}
