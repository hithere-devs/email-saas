import { Menu } from "@base-ui/react/menu";
import {
  CaretDown,
  Check,
  Clock,
  MagnifyingGlass,
  PencilSimple,
  Trash,
  X,
} from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { folders, go, lanes, useRoute } from "@/lib/routes";
import { type Outgoing, useTRPC } from "@/lib/trpc";
import { type Patch, undo, useThreadActions } from "@/lib/use-thread-actions";
import { OpenSample } from "../open-sample";
import { Logo } from "../postmark";
import { type Action, CommandBar } from "./command-bar";
import { Composer, type Draft } from "./composer";
import { Drafts } from "./drafts";
import { Settings, setTheme, signOut } from "./settings";
import { Shortcuts } from "./shortcuts";
import { SnoozeMenu } from "./snooze-menu";
import { ListSkeleton, ThreadList } from "./thread-list";
import { ThreadView } from "./thread-view";

type User = { name: string; email: string; isGuest: boolean };
type Panel = "command" | "settings" | "shortcuts" | null;

export function MailApp({ user }: { user: User }) {
  const trpc = useTRPC();
  const canAddSample = useQuery(trpc.welcome.queryOptions()).data?.sampleMailbox;
  const mailboxes = useQuery(trpc.mailboxes.queryOptions());
  const box = mailboxes.data?.[0];
  if (mailboxes.isPending)
    return (
      <Frame>
        <ListSkeleton />
      </Frame>
    );
  if (mailboxes.isError)
    return (
      <Frame>
        <div className="grid justify-items-start gap-4 p-8">
          <p>Your mail did not load.</p>
          <button type="button" className="button button-line" onClick={() => mailboxes.refetch()}>
            Try again
          </button>
        </div>
      </Frame>
    );
  if (!box)
    return (
      <Frame>
        <div className="mx-auto grid max-w-lg gap-4 px-6 py-20">
          <h1 className="wide text-3xl font-bold">Add your first mailbox</h1>
          <p className="leading-relaxed text-faded">
            Connecting Gmail and Outlook is not ready in this early version.
            {canAddSample && " You can look around with made-up mail for now."}
          </p>
          {canAddSample && <OpenSample>Add the sample mailbox</OpenSample>}
          <button
            type="button"
            className="button button-quiet justify-self-start"
            onClick={signOut}
          >
            Sign out
          </button>
        </div>
      </Frame>
    );
  return <Workspace user={user} box={box} />;
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh flex-col p-2 sm:p-4">
      <div className="flex h-12 items-center gap-2.5 px-2 font-semibold">
        <Logo className="h-6 text-stamp" /> Hithere Mail
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-lg bg-sheet">{children}</div>
    </div>
  );
}

function Workspace({
  user,
  box,
}: {
  user: User;
  box: { id: string; address: string; name: string; provider: string };
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const act = useThreadActions();
  const { place, threadId } = useRoute();
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState<Panel>(null);
  const [writing, setWriting] = useState<Draft | null>(null);
  const [replying, setReplying] = useState(false);
  const [snoozing, setSnoozing] = useState(false);

  const counts = useQuery(trpc.counts.queryOptions(undefined, { refetchInterval: 30_000 }));
  const list = useInfiniteQuery(
    trpc.threads.infiniteQueryOptions(
      { view: place === "drafts" ? "reply" : place },
      {
        getNextPageParam: (page) => page.nextCursor,
        enabled: place !== "drafts",
        refetchInterval: 30_000,
      },
    ),
  );
  const threads = useMemo(
    () => list.data?.pages.flatMap((page) => page.threads) ?? [],
    [list.data],
  );
  useOutbox(() => go("drafts"));

  // A new place starts from the top with nothing selected.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the place changes
  useEffect(() => {
    setCursor(0);
    setSelected(new Set());
  }, [place]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the conversation changes
  useEffect(() => {
    setReplying(false);
    setSnoozing(false);
  }, [threadId]);

  const openIndex = threadId ? threads.findIndex((t) => t.id === threadId) : -1;
  const open = useCallback((id: string) => go(place, id), [place]);
  const step = (by: 1 | -1) => {
    if (threadId) {
      const next = threads[openIndex + by];
      if (next && openIndex >= 0) {
        setCursor(openIndex + by);
        go(place, next.id, { replace: true });
      }
    } else setCursor((c) => Math.max(0, Math.min(threads.length - 1, c + by)));
  };
  /** Leaves a finished conversation for the next one, or for the list when none is left. */
  const advance = () => {
    const next = openIndex >= 0 ? (threads[openIndex + 1] ?? threads[openIndex - 1]) : undefined;
    setCursor(Math.max(0, Math.min(openIndex, threads.length - 2)));
    go(place, next?.id, { replace: true });
  };
  const finish = (patch: Patch, message: string) => {
    if (threadId) {
      const id = threadId;
      if (patch.unread) go(place);
      else advance();
      act([id], patch, message);
      return;
    }
    const ids = selected.size ? [...selected] : threads[cursor] ? [threads[cursor].id] : [];
    act(ids, patch, ids.length > 1 ? `${message}: ${ids.length}` : message);
    setSelected(new Set());
    if (!("unread" in patch))
      setCursor((c) => Math.max(0, Math.min(c, threads.length - ids.length - 1)));
  };
  const star = () => {
    const thread = threadId ? threads[openIndex] : threads[cursor];
    if (thread) act([thread.id], { starred: !thread.starred });
  };
  const toggle = (id: string) =>
    setSelected((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const write = () =>
    setWriting({
      id: crypto.randomUUID(),
      mailboxId: box.id,
      threadId: null,
      to: [],
      cc: [],
      bcc: [],
      subject: "",
      html: "",
      track: false,
    });
  const openDraft = (draft: Draft) => {
    if (!draft.threadId) return setWriting(draft);
    queryClient
      .invalidateQueries({ queryKey: trpc.thread.queryKey({ id: draft.threadId }) })
      .then(() => {
        go(place === "drafts" ? "reply" : place, draft.threadId);
        setTimeout(() => setReplying(true));
      });
  };

  const actions: Action[] = [
    { name: "New message", keys: "C", run: write },
    ...(threadId
      ? [
          { name: "Reply", keys: "R", run: () => setReplying(true) },
          { name: "Mark done", keys: "E", run: () => finish({ status: "done" }, "Marked done") },
          { name: "Snooze", keys: "H", run: () => setSnoozing(true) },
          {
            name: "Move to trash",
            keys: "#",
            run: () => finish({ status: "trash" }, "Moved to trash"),
          },
        ]
      : []),
    ...lanes.map((lane, i) => ({
      name: `Go to ${lane.name}`,
      keys: String(i + 1),
      run: () => go(lane.id),
    })),
    ...folders.map((folder) => ({ name: `Go to ${folder.name}`, run: () => go(folder.id) })),
    { name: "Use the light theme", run: () => setTheme("light") },
    { name: "Use the dark theme", run: () => setTheme("dark") },
    { name: "Settings", run: () => setPanel("settings") },
    { name: "Keyboard shortcuts", keys: "?", run: () => setPanel("shortcuts") },
    { name: "Sign out", run: signOut },
  ];

  const keys: Record<string, () => void> = {
    j: () => step(1),
    ArrowDown: () => step(1),
    k: () => step(-1),
    ArrowUp: () => step(-1),
    Enter: () => !threadId && threads[cursor] && open(threads[cursor].id),
    o: () => !threadId && threads[cursor] && open(threads[cursor].id),
    Escape: () => (threadId ? go(place) : setSelected(new Set())),
    e: () => finish({ status: "done" }, "Marked done"),
    h: () => threadId && setSnoozing(true),
    s: star,
    u: () => finish({ unread: true }, "Marked unread"),
    "#": () => finish({ status: "trash" }, "Moved to trash"),
    x: () => !threadId && threads[cursor] && toggle(threads[cursor].id),
    r: () => threadId && setReplying(true),
    c: write,
    z: undo,
    "/": () => setPanel("command"),
    "?": () => setPanel("shortcuts"),
    ...Object.fromEntries(lanes.map((lane, i) => [String(i + 1), () => go(lane.id)])),
  };
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const busyRef = useRef(false);
  busyRef.current = Boolean(panel);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPanel((p) => (p === "command" ? null : "command"));
        return;
      }
      const target = event.target as HTMLElement;
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented ||
        busyRef.current
      )
        return;
      if (
        target.closest("input:not([type=checkbox]), textarea, [contenteditable=true], [role=menu]")
      )
        return;
      // Enter and arrows keep their normal meaning on a focused control.
      if (event.key === "Enter" && target.closest("button, a, input")) return;
      const run = keysRef.current[event.key];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const folder = folders.find((f) => f.id === place);
  return (
    <div className="flex h-dvh flex-col sm:px-4 sm:pb-4">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3 sm:h-16 sm:gap-3 sm:px-1">
        <button
          type="button"
          className="flex shrink-0 items-center gap-2.5 rounded-sm font-semibold"
          onClick={() => go("reply")}
        >
          <Logo className="h-6 text-stamp" />
          <span className="hidden md:inline">Hithere Mail</span>
        </button>
        <button
          type="button"
          onClick={() => setPanel("command")}
          className="mx-auto flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md bg-sheet px-3 text-left text-sm text-faded hover:bg-hover sm:max-w-xl"
        >
          <MagnifyingGlass size={16} className="shrink-0" />
          <span className="truncate">Search or ask</span>
          <span className="key ml-auto hidden sm:grid">/</span>
        </button>
        <button
          type="button"
          className="button button-ink hidden h-10 sm:inline-flex"
          onClick={write}
        >
          <PencilSimple size={16} /> Write
        </button>
        <Menu.Root>
          <Menu.Trigger
            className="grid size-10 shrink-0 place-items-center rounded-full border border-faded text-sm font-semibold hover:bg-hover"
            aria-label="Account menu"
          >
            {box.name.charAt(0)}
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={6} align="end" className="z-50">
              <Menu.Popup className="popup">
                <p className="px-2.5 py-2 text-sm">
                  <span className="block font-semibold">{box.name}</span>
                  <span className="text-faded">
                    {user.isGuest ? "Sample inbox, deleted after a day" : box.address}
                  </span>
                </p>
                <Menu.Separator className="my-1.5 border-t" />
                <Menu.Item className="popup-item" onClick={() => setPanel("settings")}>
                  Settings
                </Menu.Item>
                <Menu.Item className="popup-item" onClick={() => setPanel("shortcuts")}>
                  Keyboard shortcuts
                </Menu.Item>
                <Menu.Item className="popup-item" onClick={signOut}>
                  Sign out
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </header>

      <nav aria-label="Mail" className="flex shrink-0 items-end px-2 sm:px-3">
        {lanes.map((lane) => {
          const count = counts.data?.[lane.id];
          return (
            <PlaceTab key={lane.id} active={place === lane.id} onClick={() => go(lane.id)}>
              {lane.name}
              <span
                className={clsx(
                  "narrow text-sm",
                  !count?.unread && "font-normal text-faded",
                  count?.unread && "font-semibold",
                  count?.unread && lane.id === "reply" && "text-stamp",
                )}
              >
                {count?.total || ""}
                {count?.unread ? (
                  <span className="sr-only"> conversations, {count.unread} unread</span>
                ) : null}
              </span>
            </PlaceTab>
          );
        })}
        <span className="ml-auto hidden items-center pb-1 lg:flex">
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-current={place === f.id ? "page" : undefined}
              onClick={() => go(f.id)}
              className={clsx(
                "rounded-sm px-2.5 py-1.5 text-sm",
                place === f.id ? "bg-sheet font-semibold" : "text-faded hover:text-ink",
              )}
            >
              {f.name}
            </button>
          ))}
        </span>
        <Menu.Root>
          <Menu.Trigger
            className={clsx(
              "ml-auto flex items-center gap-1 rounded-sm px-2 py-2.5 text-sm lg:hidden",
              folder ? "font-semibold" : "text-faded",
            )}
          >
            {folder?.name ?? "More"} <CaretDown size={12} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={4} align="end" className="z-50">
              <Menu.Popup className="popup">
                {folders.map((f) => (
                  <Menu.Item key={f.id} className="popup-item" onClick={() => go(f.id)}>
                    {f.name}
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </nav>

      <main
        className={clsx(
          "relative min-h-0 flex-1 overflow-hidden bg-sheet sm:rounded-lg",
          place === "reply" && "sm:rounded-tl-none",
        )}
      >
        {threadId ? (
          <ThreadView
            id={threadId}
            myAddress={box.address}
            position={openIndex >= 0 ? { index: openIndex, total: threads.length } : null}
            replying={replying}
            onReplying={setReplying}
            snoozing={snoozing}
            onSnoozing={setSnoozing}
            onBack={() => go(place)}
            onStep={step}
            onAct={(patch, message) => act([threadId], patch, message)}
            onFinish={finish}
            onSent={advance}
            onUnsend={openDraft}
          />
        ) : (
          <div className="h-full overflow-y-auto pb-20 sm:pb-0">
            {selected.size > 0 && (
              <Selection
                count={selected.size}
                onDone={() => finish({ status: "done" }, "Marked done")}
                onSnooze={(until) => finish({ snoozedUntil: until }, "Snoozed")}
                onTrash={() => finish({ status: "trash" }, "Moved to trash")}
                onClear={() => setSelected(new Set())}
              />
            )}
            {place === "drafts" ? (
              <Drafts onOpen={openDraft} />
            ) : list.isPending ? (
              <ListSkeleton />
            ) : list.isError ? (
              <div className="grid justify-items-start gap-4 p-8">
                <p>This list did not load.</p>
                <button type="button" className="button button-line" onClick={() => list.refetch()}>
                  Try again
                </button>
              </div>
            ) : (
              <ThreadList
                place={place}
                threads={threads}
                cursor={cursor}
                selected={selected}
                hasMore={list.hasNextPage}
                onMore={() => !list.isFetchingNextPage && list.fetchNextPage()}
                onOpen={(id) => {
                  setCursor(threads.findIndex((t) => t.id === id));
                  open(id);
                }}
                onToggle={toggle}
                onAct={act}
              />
            )}
          </div>
        )}
      </main>

      {!threadId && !writing && (
        <button
          type="button"
          className="button button-ink fixed right-4 bottom-5 h-12 rounded-full px-5 shadow-lift sm:hidden"
          onClick={write}
        >
          <PencilSimple size={18} /> Write
        </button>
      )}
      {writing && (
        <section
          aria-label="New message"
          className="fixed inset-0 z-30 flex flex-col bg-sheet p-4 shadow-lift sm:inset-auto sm:right-8 sm:bottom-8 sm:max-h-[70vh] sm:w-[34rem] sm:rounded-lg sm:border"
        >
          <div className="flex items-center justify-between pb-1">
            <h2 className="font-semibold">New message</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close and keep the draft"
              onClick={() => setWriting(null)}
            >
              <X size={17} />
            </button>
          </div>
          <Composer
            key={writing.id}
            draft={writing}
            onClose={() => setWriting(null)}
            onSent={() => setWriting(null)}
            onUnsend={setWriting}
          />
        </section>
      )}
      <CommandBar
        open={panel === "command"}
        onOpenChange={(o) => setPanel(o ? "command" : null)}
        actions={actions}
        onOpenThread={(id) => go(place, id)}
      />
      <Settings open={panel === "settings"} onOpenChange={(o) => setPanel(o ? "settings" : null)} />
      <Shortcuts
        open={panel === "shortcuts"}
        onOpenChange={(o) => setPanel(o ? "shortcuts" : null)}
      />
    </div>
  );
}

function PlaceTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={clsx(
        "flex items-baseline gap-1 rounded-t-lg px-2.5 pt-2.5 pb-2.5 text-[0.9375rem] sm:gap-2 sm:px-5",
        active ? "bg-sheet font-bold" : "font-medium text-faded hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

function Selection({
  count,
  onDone,
  onSnooze,
  onTrash,
  onClear,
}: {
  count: number;
  onDone: () => void;
  onSnooze: (until: Date) => void;
  onTrash: () => void;
  onClear: () => void;
}) {
  return (
    <div className="sticky top-0 z-20 flex items-center gap-1 border-b bg-sheet px-4 py-1.5 text-sm">
      <span className="mr-2 font-semibold">{count} selected</span>
      <button type="button" className="button button-quiet" onClick={onDone}>
        <Check size={16} /> Done
      </button>
      <SnoozeMenu onPick={onSnooze}>
        <button type="button" className="button button-quiet">
          <Clock size={16} /> Snooze
        </button>
      </SnoozeMenu>
      <button type="button" className="button button-quiet" onClick={onTrash}>
        <Trash size={16} /> Trash
      </button>
      <button
        type="button"
        className="icon-button ml-auto"
        aria-label="Clear selection"
        onClick={onClear}
      >
        <X size={16} />
      </button>
    </div>
  );
}

/** Watches mail on its way out, then says what really happened to it. */
function useOutbox(showDrafts: () => void) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const moving = (row: Outgoing) => row.status === "queued" || row.status === "sending";
  const { data } = useQuery(
    trpc.outgoing.queryOptions(undefined, {
      refetchInterval: (query) => (query.state.data?.some(moving) ? 1500 : false),
    }),
  );
  const before = useRef<Map<string, Outgoing["status"]>>(new Map());
  const show = useRef(showDrafts);
  show.current = showDrafts;
  useEffect(() => {
    if (!data) return;
    const now = new Map(data.map((row) => [row.id, row.status]));
    for (const [id, status] of before.current) {
      if (status !== "queued" && status !== "sending") continue;
      if (now.get(id) === "failed") {
        toast("Your message was not sent. It is safe in Drafts.", {
          id: `send-${id}`,
          duration: Number.POSITIVE_INFINITY,
          action: { label: "Open Drafts", onClick: () => show.current() },
        });
      } else if (!now.has(id)) {
        toast("Sent", { id: `send-${id}`, duration: 3000, action: null });
        queryClient.invalidateQueries({ queryKey: trpc.threads.pathKey() });
        queryClient.invalidateQueries({ queryKey: trpc.thread.pathKey() });
        queryClient.invalidateQueries({ queryKey: trpc.counts.pathKey() });
      }
    }
    before.current = now;
  }, [data, queryClient, trpc]);
}
