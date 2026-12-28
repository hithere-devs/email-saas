import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { deadline, isPressing } from "@/lib/format";
import { go, hasThreads, type ListPlace, type Place, places } from "@/lib/routes";
import { may } from "@/lib/team";
import { type ThreadRow, useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { usePreferences } from "@/lib/use-preferences";
import { type Patch, useThreadActions } from "@/lib/use-thread-actions";
import { Act, Acts, Answer } from "./answer";
import type { Draft } from "./composer";
import { rowKey, Side, useDesk } from "./desk";
import { Drafts } from "./drafts";
import { WithRail } from "./rail";
import { recipients } from "./recipients";
import { Sent } from "./sent";
import { SnoozeMenu } from "./snooze-menu";
import { ListSkeleton, ThreadList } from "./thread-list";
import { ThreadView } from "./thread-view";

/** A list of conversations, and the one that is open. */
export function Lane({
  place,
  threadId,
  onOpenDraft,
}: {
  place: Place;
  threadId: string | null;
  onOpenDraft: (draft: Draft) => void;
}) {
  const trpc = useTRPC();
  const act = useThreadActions();
  const { handled, leaving, scope, view, boxOf } = useDesk();
  const { afterFinish } = usePreferences();
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [snoozing, setSnoozing] = useState(false);
  // Sent has a list of its own, with one row for each email. Here it only pages through conversations.
  const ownList = place === "drafts" || place === "today" || (place === "sent" && !threadId);
  const isList = hasThreads(place) && !ownList;

  const list = useInfiniteQuery(
    trpc.threads.infiniteQueryOptions(
      { view: isList ? (place as ListPlace) : "reply", ...scope },
      {
        getNextPageParam: (page) => page.nextCursor,
        enabled: isList,
        refetchInterval: 30_000,
      },
    ),
  );
  const threads = useMemo(() => {
    if (!isList) return [];
    const all = list.data?.pages.flatMap((page) => page.threads) ?? [];
    // Answered mail leaves its lane at once, not ten seconds later.
    if (place !== "reply" && place !== "waiting") return all;
    return all.filter((row) => {
      if (leaving.has(row.id)) return false;
      const how = handled.get(rowKey(row));
      return how !== "answered" && how !== "nudged";
    });
  }, [list.data, isList, place, handled, leaving]);

  // A new place starts from the top with nothing selected.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the place changes
  useEffect(() => {
    setCursor(0);
    setSelected(new Set());
  }, [place]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the conversation changes
  useEffect(() => setSnoozing(false), [threadId]);

  const at = Math.max(0, Math.min(cursor, threads.length - 1));
  const current = threads[at];
  const openIndex = threadId ? threads.findIndex((t) => t.id === threadId) : -1;
  const step = (by: 1 | -1) => {
    if (!threadId) return setCursor(Math.max(0, Math.min(threads.length - 1, at + by)));
    const next = threads[openIndex + by];
    if (!next || openIndex < 0) return;
    setCursor(openIndex + by);
    go(place, next.id, { replace: true });
  };
  /** Leaves a finished conversation for the next one, or for the list when none is left. */
  const advance = () => {
    if (afterFinish === "list") {
      setCursor(Math.max(0, openIndex));
      return go(place);
    }
    const next = openIndex >= 0 ? (threads[openIndex + 1] ?? threads[openIndex - 1]) : undefined;
    setCursor(Math.max(0, Math.min(openIndex, threads.length - 2)));
    go(place, next?.id, { replace: true });
  };
  const targets = selected.size ? [...selected] : current ? [current.id] : [];
  const finish = (patch: Patch, message: string) => {
    if (threadId) {
      if (patch.unread) go(place);
      else advance();
      act([threadId], patch, message);
      return;
    }
    act(targets, patch, targets.length > 1 ? `${message}: ${targets.length}` : message);
    setSelected(new Set());
  };
  const star = () => {
    const thread = threadId ? threads[openIndex] : current;
    if (thread) act([thread.id], { starred: !thread.starred });
  };
  const toggle = useCallback(
    (id: string) =>
      setSelected((ids) => {
        const next = new Set(ids);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );

  // A page with a list of its own answers to these keys itself.
  useKeys(
    !isList
      ? {}
      : {
          j: () => step(1),
          ArrowDown: () => step(1),
          k: () => step(-1),
          ArrowUp: () => step(-1),
          Enter: !threadId && current && (() => go(place, current.id)),
          o: !threadId && current && (() => go(place, current.id)),
          Escape: threadId ? () => go(place) : selected.size > 0 && (() => setSelected(new Set())),
          e: () => finish({ status: "done" }, "Marked done"),
          // The times open on your side, so they can't be behind something else that is there.
          h:
            view.kind === "context" &&
            Boolean(threadId || targets.length) &&
            (() => setSnoozing(true)),
          s: star,
          u: () => finish({ unread: true }, "Marked unread"),
          "#": () => finish({ status: "trash" }, "Moved to trash"),
          x: !threadId && current && (() => toggle(current.id)),
        },
    1,
  );

  if (threadId)
    return (
      <WithRail
        label={places.find((p) => p.id === place)?.name ?? "Mail"}
        items={threads}
        current={threadId}
        onOpen={(id) => go(place, id, { replace: true })}
      >
        <ThreadView
          key={threadId}
          id={threadId}
          position={openIndex >= 0 ? { index: openIndex, total: threads.length } : null}
          numbers
          snoozing={snoozing}
          onSnoozing={setSnoozing}
          onBack={() => go(place)}
          onStep={step}
          onAct={(patch, message) => act([threadId], patch, message)}
          onFinish={finish}
          onAnswered={advance}
        />
      </WithRail>
    );
  return (
    <div className="h-full overflow-y-auto">
      {place === "drafts" ? (
        <Drafts onOpen={onOpenDraft} />
      ) : place === "sent" ? (
        <Sent />
      ) : list.isPending ? (
        <ListSkeleton />
      ) : list.isError && !list.data ? (
        <div className="grid justify-items-start gap-4 p-7">
          <h1 className="flare text-2xl">This list did not load</h1>
          <button type="button" className="btn btn-go" onClick={() => list.refetch()}>
            Try again
          </button>
        </div>
      ) : (
        <ThreadList
          place={place}
          threads={threads}
          cursor={at}
          selected={selected}
          hasMore={list.hasNextPage}
          onMore={() => !list.isFetchingNextPage && list.fetchNextPage()}
          onOpen={(id) => {
            setCursor(threads.findIndex((t) => t.id === id));
            go(place, id);
          }}
          onToggle={toggle}
          onAct={act}
        />
      )}
      {selected.size > 0 ? (
        <Side>
          <div className="px-4 pt-3 wide:flex-1 wide:px-10 wide:pt-8">
            <h2 className="flare text-2xl">{selected.size} selected</h2>
          </div>
          <Acts>
            <ListActs
              snoozing={snoozing}
              onSnoozing={setSnoozing}
              onFinish={finish}
              canFinish={place !== "done"}
              canTrash={place !== "trash"}
            />
            <Act name="Clear" keys="Esc" onClick={() => setSelected(new Set())} />
          </Acts>
        </Side>
      ) : (
        current && (
          <Side>
            <Peek
              key={current.id}
              row={current}
              onOpen={() => go(place, current.id)}
              acts={
                may(boxOf(current.mailboxId), "answer") && (
                  <ListActs
                    snoozing={snoozing}
                    onSnoozing={setSnoozing}
                    onFinish={finish}
                    canFinish={current.status === "inbox"}
                    canTrash={current.status !== "trash"}
                  />
                )
              }
            />
          </Side>
        )
      )}
    </div>
  );
}

function ListActs({
  snoozing,
  onSnoozing,
  onFinish,
  canFinish,
  canTrash,
}: {
  snoozing: boolean;
  onSnoozing: (open: boolean) => void;
  onFinish: (patch: Patch, message: string) => void;
  canFinish: boolean;
  canTrash: boolean;
}) {
  return (
    <>
      {canFinish ? (
        <>
          <Act name="Done" keys="E" onClick={() => onFinish({ status: "done" }, "Marked done")} />
          <SnoozeMenu
            open={snoozing}
            onOpenChange={onSnoozing}
            onPick={(until) => onFinish({ snoozedUntil: until }, "Snoozed")}
          >
            <Act name="Snooze" keys="H" />
          </SnoozeMenu>
        </>
      ) : (
        <Act
          name="Move back"
          onClick={() =>
            onFinish({ status: "inbox", snoozedUntil: null }, "Moved back to your lanes")
          }
        />
      )}
      {canTrash && (
        <Act
          name="Trash"
          keys="#"
          onClick={() => onFinish({ status: "trash" }, "Moved to trash")}
        />
      )}
    </>
  );
}

/** Your side of the row the cursor is on, so most mail never has to be opened. */
function Peek({
  row,
  acts,
  onOpen,
}: {
  row: ThreadRow;
  acts: React.ReactNode;
  onOpen: () => void;
}) {
  const trpc = useTRPC();
  const { boxOf } = useDesk();
  // Wait a moment, so holding J does not load every conversation on the way.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 90);
    return () => clearTimeout(timer);
  }, []);
  const { data } = useQuery(trpc.thread.queryOptions({ id: row.id }, { enabled: settled }));
  const answerable = (row.lane === "reply" || row.lane === "waiting") && row.status === "inbox";
  const { to, cc } = recipients(data?.messages.at(-1), boxOf(row.mailboxId).address);
  return (
    <div className="flex min-h-0 flex-col max-wide:hidden wide:flex-1">
      {(row.summary || row.dueAt) && (
        <div className="px-10 pt-5">
          {row.dueAt && answerable && (
            <p className={isPressing(row.dueAt) ? "font-semibold text-ember" : "font-semibold"}>
              {deadline(row.dueAt)}
            </p>
          )}
          {row.summary && <p className="mt-1 text-pretty">{row.summary}</p>}
        </div>
      )}
      {answerable ? (
        <Answer
          thread={row}
          choices={data?.choices ?? []}
          to={to}
          cc={cc}
          unfinished={data?.draft}
          loading={!data}
          onAnswered={() => {}}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-5">
          {!row.summary && <p className="text-pretty">{row.snippet}</p>}
        </div>
      )}
      <Acts>
        {acts}
        <Act name="Open" keys="O" onClick={onOpen} />
      </Acts>
    </div>
  );
}
