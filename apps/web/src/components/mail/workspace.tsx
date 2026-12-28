import { PencilSimple } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { personName } from "@/lib/format";
import { folders, go, lanes, useRoute } from "@/lib/routes";
import { type Outgoing, type Person, useTRPC, useTRPCClient } from "@/lib/trpc";
import { dropUndo, pushUndo, undo } from "@/lib/undo";
import { press, useKeys } from "@/lib/use-keys";
import { Assistant, useAssistant } from "./assistant";
import { Autopilot } from "./autopilot";
import type { Draft } from "./composer";
import { DeskProvider, type How, type Resumed, rowKey, type View } from "./desk";
import { AccountMenu, Header } from "./header";
import { Lane } from "./lane";
import { type Action, Search } from "./search";
import { Settings, setTheme, signOut } from "./settings";
import { Shortcuts } from "./shortcuts";
import { SyncStatus } from "./sync-status";
import { Today } from "./today";
import { Write } from "./write";

export type User = { name: string; email: string; isGuest: boolean };
type Box = { id: string; address: string; name: string; provider: string };

const TAKE_BACK_MS = 10_000;

/** Mail someone chose to keep while skimming, so Today does not ask about it again tomorrow. */
const KEPT = "kept-mail";
function readKept(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEPT) ?? "[]");
  } catch {
    return [];
  }
}
const saveKept = (key: string) =>
  localStorage.setItem(KEPT, JSON.stringify([...readKept(), key].slice(-500)));

export function Workspace({ user, box }: { user: User; box: Box }) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const { place, threadId } = useRoute();
  const { data: server } = useQuery(
    trpc.server.queryOptions(undefined, { staleTime: Number.POSITIVE_INFINITY }),
  );

  const [view, setView] = useState<View>({ kind: "context" });
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [handled, setHandled] = useState<ReadonlyMap<string, How>>(
    () => new Map(readKept().map((key) => [key, "kept"])),
  );
  const [resumed, setResumed] = useState<Resumed | null>(null);
  const [clear, setClear] = useState(false);
  const assistant = useAssistant();
  const close = useCallback(() => setView({ kind: "context" }), []);

  const refreshMail = useCallback(() => {
    for (const key of [
      trpc.threads.pathKey(),
      trpc.thread.pathKey(),
      trpc.counts.pathKey(),
      trpc.today.pathKey(),
      trpc.autopilot.pathKey(),
      trpc.outgoing.pathKey(),
    ])
      queryClient.invalidateQueries({ queryKey: key });
  }, [queryClient, trpc]);
  useOutbox(() => go("drafts"), refreshMail);

  const unhandle = useCallback(
    (id: string) =>
      setHandled((all) => new Map([...all].filter(([key]) => !key.startsWith(`${id} `)))),
    [],
  );

  /** Brings a message back to where it was being written. */
  const resume = (next: Resumed) => {
    unhandle(next.threadId);
    setResumed(next);
    close();
    if (place !== "today" || threadId) go(place === "drafts" ? "reply" : place, next.threadId);
  };
  const openDraft = async (draft: Draft) => {
    if (!draft.threadId) return setView({ kind: "write", draft });
    await queryClient.invalidateQueries({ queryKey: trpc.thread.queryKey({ id: draft.threadId }) });
    resume({ threadId: draft.threadId, draft });
  };
  const latest = useRef({ openDraft, resume });
  latest.current = { openDraft, resume };

  const announce = ({ id, to }: { id: string; to: Person[] }) => {
    const takeBack = async () => {
      dropUndo(id);
      try {
        const draft = await client.unsend.mutate({ id });
        toast.dismiss(`send-${id}`);
        queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
        latest.current.openDraft(draft);
      } catch {
        toast("Too late, it has been sent", { id: `send-${id}`, action: null, duration: 4000 });
      }
    };
    pushUndo(id, takeBack);
    setTimeout(() => dropUndo(id), TAKE_BACK_MS);
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
    const [first] = to;
    toast(
      `Sending to ${first ? personName(first) : "them"}${to.length > 1 ? ` and ${to.length - 1} more` : ""} in 10 seconds`,
      {
        id: `send-${id}`,
        duration: TAKE_BACK_MS - 500,
        action: { label: "Take it back", onClick: takeBack },
      },
    );
  };

  // Autopilot turns "by Friday" into a time, so it needs to know where the reader is.
  const { data: autopilot } = useQuery(trpc.autopilot.queryOptions());
  const { mutate: updateAutopilot } = useMutation(trpc.updateAutopilot.mutationOptions());
  const told = useRef(false);
  useEffect(() => {
    if (!autopilot || told.current) return;
    told.current = true;
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    if (timeZone && autopilot.timeZone !== timeZone) updateAutopilot({ timeZone });
  }, [autopilot, updateAutopilot]);

  const { mutate: receiveSample } = useMutation(
    trpc.receiveSample.mutationOptions({
      onSuccess: ({ subject }) => {
        toast(`New mail: ${subject}`);
        refreshMail();
      },
      onError: (error) => toast(error.message),
    }),
  );

  const write = () =>
    setView({
      kind: "write",
      draft: {
        id: crypto.randomUUID(),
        mailboxId: box.id,
        threadId: null,
        to: [],
        cc: [],
        bcc: [],
        subject: "",
        html: "",
        track: false,
      },
    });
  const openThread = (id: string) => go(place === "autopilot" ? "today" : place, id);

  // Going somewhere else ends a search, but keeps a letter or the assistant open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the place changes
  useEffect(() => {
    setView((v) => (v.kind === "search" ? { kind: "context" } : v));
  }, [place, threadId]);

  useKeys({
    c: write,
    z: undo,
    t: () => go("today"),
    "/": () => setView({ kind: "search" }),
    "?": () => setView({ kind: "shortcuts" }),
    Escape: view.kind !== "context" && close,
    ...Object.fromEntries(lanes.map((lane, i) => [String(i + 1), () => go(lane.id)])),
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setView((v) => ({ kind: v.kind === "search" ? "context" : "search" }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const actions: Action[] = [
    { name: "Write a message", keys: "C", run: write },
    ...(threadId || place === "today"
      ? [
          { name: "Mark done", keys: "E", run: () => press("e") },
          { name: "Snooze", keys: "H", run: () => press("h") },
        ]
      : []),
    ...(threadId
      ? [
          { name: "Reply", keys: "R", run: () => press("r") },
          { name: "Move to trash", keys: "#", run: () => press("#") },
        ]
      : []),
    { name: "Go to Today", keys: "T", run: () => go("today") },
    ...lanes.map((lane, i) => ({
      name: `Go to ${lane.name}`,
      keys: String(i + 1),
      run: () => go(lane.id),
    })),
    ...folders.map((folder) => ({ name: `Go to ${folder.name}`, run: () => go(folder.id) })),
    { name: "Autopilot, rules and writing style", run: () => go("autopilot") },
    ...(box.provider === "sample"
      ? [{ name: "Receive a sample email", run: () => receiveSample() }]
      : []),
    { name: "Use the light theme", run: () => setTheme("light") },
    { name: "Use the dark theme", run: () => setTheme("dark") },
    { name: "Settings", run: () => setView({ kind: "settings" }) },
    { name: "Keyboard shortcuts", keys: "?", run: () => setView({ kind: "shortcuts" }) },
    { name: "Sign out", run: signOut },
  ];

  const desk = useMemo(
    () => ({
      box,
      ai: server?.chat ?? null,
      canTrack: server?.canTrack ?? true,
      view,
      open: setView,
      close,
      slot,
      handled,
      handle: (row: { id: string; lastMessageAt: Date }, how: How) => {
        setHandled((all) => new Map(all).set(rowKey(row), how));
        if (how === "kept") saveKept(rowKey(row));
      },
      unhandle,
      resumed,
      clearResumed: () => setResumed(null),
      receiveSample: () => receiveSample(),
      clear,
      setClear,
    }),
    [box, server, view, close, slot, handled, unhandle, resumed, receiveSample, clear],
  );

  const account = <AccountMenu user={user} box={box} onOpen={setView} />;
  const talking = view.kind === "assistant" && assistant.turns.length > 0;
  return (
    <DeskProvider
      value={{
        ...desk,
        announce,
        resume,
        answer: ({ thread, to, text, track, nudge }) => {
          desk.handle(thread, nudge ? "nudged" : "answered");
          client.answer.mutate({ threadId: thread.id, text, track }).then(
            ({ id }) => announce({ id, to }),
            () => {
              unhandle(thread.id);
              toast("That reply was not saved, so it won't be sent.", {
                duration: 20_000,
                action: {
                  label: "Go back to it",
                  onClick: () => latest.current.resume({ threadId: thread.id, text }),
                },
              });
            },
          );
        },
      }}
    >
      <div className="desk">
        <Header place={place} account={account} />
        <main
          className="relative flex min-h-0 flex-col overflow-hidden"
          onPointerDown={() => view.kind === "search" && close()}
        >
          <SyncStatus />
          <div className="relative min-h-0 flex-1">
            {place === "today" && !threadId ? (
              <Today />
            ) : place === "autopilot" ? (
              <Autopilot onOpenThread={openThread} />
            ) : (
              <Lane place={place} threadId={threadId} onOpenDraft={openDraft} />
            )}
          </div>
        </main>
        <aside
          aria-label="Your side"
          className={clsx(
            "field relative z-20 flex min-h-0 flex-col pb-[env(safe-area-inset-bottom)] wide:col-start-2 wide:row-span-2 wide:row-start-1",
            view.kind !== "context" && "max-wide:fixed max-wide:inset-0 max-wide:z-30",
            clear && view.kind === "context" && "bg-transparent!",
          )}
        >
          <Search
            actions={actions}
            onOpenThread={openThread}
            onAsk={(text) => {
              setView({ kind: "assistant" });
              assistant.ask(text);
            }}
            hasTalk={assistant.turns.length > 0 && !talking}
          >
            <button type="button" className="btn btn-text px-2.5 text-ink" onClick={write}>
              <PencilSimple size={16} className="wide:hidden" aria-hidden="true" />
              Write{" "}
              <span aria-hidden="true" className="key max-wide:hidden">
                C
              </span>
            </button>
            <span className="max-wide:hidden">{account}</span>
          </Search>
          <div
            ref={setSlot}
            hidden={view.kind !== "context"}
            className="flex min-h-0 flex-col wide:flex-1"
          />
          {view.kind === "assistant" && <Assistant talk={assistant} onOpenThread={openThread} />}
          {view.kind === "write" && <Write key={view.draft.id} draft={view.draft} />}
          {view.kind === "settings" && <Settings />}
          {view.kind === "shortcuts" && <Shortcuts />}
        </aside>
      </div>
    </DeskProvider>
  );
}

/** Watches mail on its way out, then says what really happened to it. */
function useOutbox(showDrafts: () => void, refreshMail: () => void) {
  const trpc = useTRPC();
  const moving = (row: Outgoing) => row.status === "queued" || row.status === "sending";
  const { data } = useQuery(
    trpc.outgoing.queryOptions(undefined, {
      refetchInterval: (query) => (query.state.data?.some(moving) ? 1500 : false),
    }),
  );
  const before = useRef<Map<string, Outgoing["status"]>>(new Map());
  const calls = useRef({ showDrafts, refreshMail });
  calls.current = { showDrafts, refreshMail };
  useEffect(() => {
    if (!data) return;
    const now = new Map(data.map((row) => [row.id, row.status]));
    for (const [id, status] of before.current) {
      if (status !== "queued" && status !== "sending") continue;
      if (now.get(id) === "failed") {
        toast("Your message was not sent. It is safe in Drafts.", {
          id: `send-${id}`,
          duration: Number.POSITIVE_INFINITY,
          action: { label: "Open Drafts", onClick: () => calls.current.showDrafts() },
        });
      } else if (!now.has(id)) {
        toast("Sent", { id: `send-${id}`, duration: 2500, action: null });
        calls.current.refreshMail();
      }
    }
    before.current = now;
  }, [data]);
}
