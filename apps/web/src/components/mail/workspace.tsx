import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { textToHtml } from "@/lib/clean-html";
import { coming, personName } from "@/lib/format";
import { takeArrived, useBackCloses } from "@/lib/phone";
import {
  folders,
  go,
  hasThreads,
  isFeaturePlace,
  lanes,
  openTask,
  type Place,
  places,
  useRoute,
} from "@/lib/routes";
import { readMailbox, saveMailbox } from "@/lib/scope";
import { isScheduled } from "@/lib/send-later";
import { withSignature } from "@/lib/signature";
import { may, sayHeld } from "@/lib/team";
import {
  type Mailbox,
  type Outgoing,
  type Person,
  type TaskRow,
  useTRPC,
  useTRPCClient,
} from "@/lib/trpc";
import { dropUndo, pushUndo, undo } from "@/lib/undo";
import { useFeatures } from "@/lib/use-features";
import { press, useKeys } from "@/lib/use-keys";
import { usePreferences, useUpdatePreferences } from "@/lib/use-preferences";
import { useSentNews } from "@/lib/use-sent-news";
import { useAgent, useTaskActions, useTasksForYou } from "@/lib/use-tasks";
import { noteSpoken } from "@/lib/voice";
import { FeaturePage } from "../features";
import { Autopilot } from "./autopilot";
import { BottomBar } from "./bar";
import { Cleanup } from "./cleanup";
import type { Draft } from "./composer";
import { Countdown } from "./countdown";
import { DeskProvider, type How, type Resumed, rowKey, type View } from "./desk";
import { Family } from "./family";
import { AccountMenu, Header } from "./header";
import { Lane } from "./lane";
import { KeptAside } from "./notices";
import { type Action, Search } from "./search";
import { Settings, setTheme, signOut } from "./settings";
import { Shortcuts } from "./shortcuts";
import { SyncStatus } from "./sync-status";
import { TaskPanel } from "./task";
import { TaskPage } from "./task-page";
import { Tasks } from "./tasks";
import { Tell } from "./tell";
import { Today } from "./today";
import { Write } from "./write";

export type User = { name: string; email: string; isGuest: boolean };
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

export function Workspace({ user, boxes }: { user: User; boxes: Mailbox[] }) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const { place, threadId, section, part, task, page } = useRoute();
  const preferences = usePreferences();
  const features = useFeatures();
  useSentNews();
  const { data: server } = useQuery(
    trpc.server.queryOptions(undefined, { staleTime: Number.POSITIVE_INFINITY }),
  );

  // Something on top of your side, over what belongs there: the open task, or the screen's own part.
  const [over, setView] = useState<View | null>(null);
  const view = useMemo<View>(
    () => over ?? (task ? { kind: "task", id: task } : { kind: "context" }),
    [over, task],
  );
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [handled, setHandled] = useState<ReadonlyMap<string, How>>(
    () => new Map(readKept().map((key) => [key, "kept"])),
  );
  const [resumed, setResumed] = useState<Resumed | null>(null);
  const [clear, setClear] = useState(false);

  // One mailbox on its own is never a choice, and a mailbox that is gone is not one either.
  const [picked, setPicked] = useState(readMailbox);
  const only = boxes.length > 1 ? (boxes.find((box) => box.id === picked) ?? null) : null;
  const onlyId = only?.id;
  const scope = useMemo(() => (onlyId ? { mailboxId: onlyId } : {}), [onlyId]);
  const pickMailbox = (id: string | null) => {
    setPicked(id);
    saveMailbox(id);
    // An open conversation may belong to a mailbox that is no longer in view.
    if (threadId) go(place);
  };
  const boxOf = (id: string) => boxes.find((box) => box.id === id) ?? (boxes[0] as Mailbox);
  // Some shared mailboxes can only be read, so new mail then comes from another one.
  const writable = boxes.filter((box) => may(box, "answer"));
  const sender =
    [only?.id, preferences.defaultMailboxId]
      .map((id) => writable.find((box) => box.id === id))
      .find(Boolean) ??
    writable[0] ??
    boxOf("");
  const agent = useAgent().data?.model ?? null;
  const forYou = useTasksForYou(task);
  const { start } = useTaskActions();
  const latestView = useRef({ over, task });
  latestView.current = { over, task };
  /** Takes away the top layer: first what was opened over a task, then the task itself. */
  const close = useCallback(() => {
    if (latestView.current.over) setView(null);
    else if (latestView.current.task) openTask(null);
  }, []);
  useBackCloses(Boolean(over), close);
  const showTask = useCallback((id: string) => {
    setView(null);
    openTask(id);
  }, []);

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
  const leaving = useOutbox(() => go("drafts"), refreshMail);

  const unhandle = useCallback(
    (id: string) =>
      setHandled((all) => new Map([...all].filter(([key]) => !key.startsWith(`${id} `)))),
    [],
  );

  /** Brings a message back to where it was being written. */
  const resume = (next: Resumed) => {
    unhandle(next.threadId);
    setResumed(next);
    // The reply is written on your side, so whatever is there makes room.
    setView(null);
    if (task) openTask(null);
    if (place === "today" && !threadId) return;
    go(place === "drafts" ? "reply" : hasThreads(place) ? place : "today", next.threadId);
  };
  const openDraft = async (draft: Draft) => {
    if (!draft.threadId) return setView({ kind: "write", draft });
    await queryClient.invalidateQueries({ queryKey: trpc.thread.queryKey({ id: draft.threadId }) });
    resume({ threadId: draft.threadId, draft });
  };
  const latest = useRef({ openDraft, resume });
  latest.current = { openDraft, resume };

  const announce = ({ id, to, sendAt }: { id: string; to: Person[]; sendAt: Date }) => {
    const wait = sendAt.getTime() - Date.now();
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
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
    const [first] = to;
    const name = `${first ? personName(first) : "them"}${to.length > 1 ? ` and ${to.length - 1} more` : ""}`;
    if (wait < 1500) return void toast(`Sending to ${name}`, { id: `send-${id}`, duration: 3000 });
    pushUndo(id, takeBack);
    setTimeout(() => dropUndo(id), Math.min(wait, 60_000));
    if (isScheduled(sendAt))
      return void toast(`Goes to ${name} ${coming(sendAt)}`, {
        id: `send-${id}`,
        duration: 10_000,
        action: { label: "Take it back", onClick: takeBack },
      });
    toast(<Countdown to={name} until={sendAt} />, {
      id: `send-${id}`,
      duration: wait - 400,
      action: { label: "Take it back", onClick: takeBack },
    });
  };

  // Autopilot turns "by Friday" into a time, so it needs to know where the reader is.
  const { mutate: updatePreferences } = useUpdatePreferences();
  const { timeZone } = preferences;
  const told = useRef(false);
  useEffect(() => {
    if (!timeZone || told.current) return;
    told.current = true;
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (here && timeZone !== here) updatePreferences({ timeZone: here });
  }, [timeZone, updatePreferences]);

  const { mutate: receiveSample } = useMutation(
    trpc.receiveSample.mutationOptions({
      onSuccess: ({ subject }) => {
        toast(`New mail: ${subject}`);
        refreshMail();
      },
      onError: (error) => toast(error.message),
    }),
  );

  const write = (first: Partial<Draft> = {}) => {
    if (!writable.length) return void toast("You can only read the mailboxes here, not write.");
    setView({
      kind: "write",
      draft: {
        id: crypto.randomUUID(),
        mailboxId: sender.id,
        threadId: null,
        to: [],
        cc: [],
        bcc: [],
        subject: "",
        html: withSignature("", sender.signature),
        track: preferences.trackByDefault,
        files: [],
        ...first,
      },
    });
  };
  // Something another app handed over, or a shortcut on the icon.
  const begin = useRef(write);
  begin.current = write;
  const signature = useRef(sender.signature);
  signature.current = sender.signature;
  useEffect(() => {
    const what = takeArrived();
    if (what?.do === "search") setView({ kind: "search" });
    if (what?.do !== "write") return;
    const { to, cc, subject, text } = what;
    const html = withSignature(text ? textToHtml(text) : "", signature.current);
    begin.current({ to, cc, subject, html });
  }, []);
  // A notification was pressed while the app was open.
  useEffect(() => {
    const heard = ({ data }: MessageEvent) => {
      if (data?.type === "news") refreshMail();
      if (data?.type !== "go" || typeof data.url !== "string") return;
      const { pathname, searchParams } = new URL(data.url, window.location.origin);
      const [, , to, part] = pathname.split("/");
      const known = places.find((p) => p.id === to)?.id;
      if (!known) return;
      setView(null);
      refreshMail();
      go(known, part ? decodeURIComponent(part) : null);
      const wanted = searchParams.get("task");
      if (wanted) openTask(wanted);
    };
    navigator.serviceWorker?.addEventListener("message", heard);
    return () => navigator.serviceWorker?.removeEventListener("message", heard);
  }, [refreshMail]);
  const openThread = (id: string) => go(hasThreads(place) ? place : "today", id);
  // Leaving the settings goes back to what was on screen before.
  const before = useRef<Place>("today");
  if (place !== "settings") before.current = place;

  // Going somewhere else ends a search, but keeps a letter or a new task open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the place changes
  useEffect(() => {
    setView((v) => (v?.kind === "search" ? null : v));
  }, [place, threadId]);

  // The task on screen does not have to be pointed at.
  const elsewhere = useMemo(() => {
    const away = (list: TaskRow[]) =>
      view.kind === "task" ? list.filter((row) => row.id !== view.id) : list;
    return { asking: away(forYou.asking), news: away(forYou.news), active: away(forYou.active) };
  }, [forYou, view]);
  /** The task that needs the person most: a question first, then a result, then what is running. */
  const pressing = elsewhere.asking[0] ?? elsewhere.news[0] ?? elsewhere.active[0];
  useKeys({
    q: pressing && (() => showTask(pressing.id)),
    c: () => write(),
    z: undo,
    t: () => go("today"),
    "/": () => setView({ kind: "search" }),
    "?": () => setView({ kind: "shortcuts" }),
    ",": () => go("settings"),
    Escape: view.kind !== "context" ? close : place === "settings" && (() => go(before.current)),
    ...Object.fromEntries(lanes.map((lane, i) => [String(i + 1), () => go(lane.id)])),
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setView((v) => (v?.kind === "search" ? null : { kind: "search" }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A file dropped next to a letter should not replace the whole app.
  useEffect(() => {
    const ignore = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", ignore);
    window.addEventListener("drop", ignore);
    return () => {
      window.removeEventListener("dragover", ignore);
      window.removeEventListener("drop", ignore);
    };
  }, []);

  const actions: Action[] = [
    { name: "Write a message", keys: "C", run: () => write() },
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
    { name: "Go to the agent's tasks", run: () => go("tasks") },
    { name: "Go to Rules, and what autopilot did", run: () => go("autopilot") },
    { name: "Clean up newsletters", run: () => go("cleanup") },
    ...places.flatMap(({ id, name }) =>
      isFeaturePlace(id) && features?.[id].on ? [{ name: `Go to ${name}`, run: () => go(id) }] : [],
    ),
    ...(agent ? [{ name: "Give the agent a task", run: () => setView({ kind: "tell" }) }] : []),
    ...(pressing
      ? [{ name: `Open the task "${pressing.title}"`, keys: "Q", run: () => showTask(pressing.id) }]
      : []),
    ...(boxes.length > 1
      ? [
          { name: "Show all mailboxes", run: () => pickMailbox(null) },
          ...boxes.map((box) => ({
            name: `Show only ${box.label}`,
            run: () => pickMailbox(box.id),
          })),
          { name: "Switch mailbox", keys: "M", run: () => press("m") },
        ]
      : []),
    { name: "Add another mailbox", run: () => go("settings", "mailboxes") },
    ...(boxes.some((box) => box.provider === "sample")
      ? [{ name: "Receive a sample email", run: () => receiveSample() }]
      : []),
    { name: "Use the light theme", run: () => setTheme("light") },
    { name: "Use the dark theme", run: () => setTheme("dark") },
    { name: "Settings", keys: ",", run: () => go("settings") },
    { name: "Saved texts", run: () => go("settings", "texts") },
    { name: "Vacation reply", run: () => go("settings", "away") },
    { name: "Blocked senders", run: () => go("settings", "screener") },
    { name: "Keyboard shortcuts", keys: "?", run: () => setView({ kind: "shortcuts" }) },
    { name: "Sign out", run: signOut },
  ];

  const desk = useMemo(
    () => ({
      ai: server?.chat ?? null,
      agent,
      canTrack: server?.canTrack ?? true,
      view,
      open: (next: View) => (next.kind === "task" ? showTask(next.id) : setView(next)),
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
    [server, agent, showTask, view, close, slot, handled, unhandle, resumed, receiveSample, clear],
  );

  const account = <AccountMenu user={user} onOpen={setView} />;
  return (
    <DeskProvider
      value={{
        ...desk,
        boxes,
        only,
        pickMailbox,
        scope,
        tagged: boxes.length > 1 && !only,
        sender,
        boxOf,
        leaving,
        announce,
        resume,
        answer: ({ thread, to, text, track, files, sendAt, nudge, followUp, written }) => {
          desk.handle(thread, nudge ? "nudged" : "answered");
          const fileIds = files.map((file) => file.id);
          client.answer
            .mutate({ threadId: thread.id, text, track, sendAt, fileIds, followUp, written })
            .then(
              (sent) =>
                sent.held ? sayHeld() : announce({ id: sent.id, to, sendAt: sent.sendAt }),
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
        <Header place={place} reading={Boolean(threadId)} account={account} />
        <main
          className="relative flex min-h-0 flex-col overflow-hidden max-wide:row-start-2"
          onPointerDown={() => view.kind === "search" && close()}
        >
          <SyncStatus />
          {!threadId && !page && <Family place={place} />}
          <div className="relative min-h-0 flex-1">
            {place === "today" && !threadId ? (
              <Today key={onlyId ?? "all"} />
            ) : place === "cleanup" ? (
              <Cleanup key={onlyId ?? "all"} />
            ) : place === "autopilot" ? (
              <Autopilot onOpenThread={openThread} />
            ) : page ? (
              <TaskPage key={`${page.task} ${page.list ?? page.call}`} {...page} />
            ) : place === "tasks" ? (
              <Tasks open={task} news={forYou.news} />
            ) : isFeaturePlace(place) ? (
              <FeaturePage key={place} name={place} part={part} />
            ) : place === "settings" ? (
              <Settings section={section} />
            ) : (
              <Lane
                key={onlyId ?? "all"}
                place={place}
                threadId={threadId}
                onOpenDraft={openDraft}
              />
            )}
          </div>
        </main>
        <aside
          aria-label="Your side"
          className={clsx(
            "field relative z-20 flex min-h-0 flex-col pb-[env(safe-area-inset-bottom)] wide:col-start-2 wide:row-span-2 wide:row-start-1",
            "max-wide:row-start-3",
            view.kind !== "context" &&
              "max-wide:fixed max-wide:inset-0 max-wide:z-30 max-wide:overscroll-contain max-wide:pt-[env(safe-area-inset-top)]",
            clear && view.kind === "context" && "bg-transparent!",
          )}
        >
          <Search
            actions={actions}
            onOpenThread={openThread}
            forYou={elsewhere}
            onTell={(text, spoken) => {
              setView(null);
              start.mutate(
                { text, mailboxId: onlyId },
                { onSuccess: ({ id }) => spoken && noteSpoken(id) },
              );
            }}
          >
            <button type="button" className="btn btn-text px-2.5 text-ink" onClick={() => write()}>
              Write{" "}
              <span aria-hidden="true" className="key">
                C
              </span>
            </button>
            {account}
          </Search>
          <div
            ref={setSlot}
            hidden={view.kind !== "context"}
            className="flex min-h-0 flex-col wide:flex-1"
          />
          {/* It stays where it was while something else is on top of it for a moment. */}
          {task && (
            <TaskPanel
              key={task}
              id={task}
              shown={view.kind === "task"}
              onChanged={refreshMail}
              onOpenThread={openThread}
            />
          )}
          {view.kind === "tell" && <Tell text={view.text} drop={view.drop} />}
          {view.kind === "write" && (
            <Write key={view.draft.id} draft={view.draft} edit={view.edit} />
          )}
          {view.kind === "aside" && <KeptAside />}
          {view.kind === "shortcuts" && <Shortcuts />}
          {view.kind === "context" && !threadId && !page && (
            <BottomBar
              place={place}
              tasks={{
                count: elsewhere.asking.length + elsewhere.news.length,
                asks: elsewhere.asking.length > 0,
              }}
              onWrite={() => write()}
            />
          )}
        </aside>
      </div>
    </DeskProvider>
  );
}

const leaves = (row: Outgoing) => row.status === "queued" || row.status === "sending";

/** Watches mail on its way out, then says what really happened to it. */
function useOutbox(showDrafts: () => void, refreshMail: () => void) {
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.outgoing.queryOptions(
      {},
      {
        refetchInterval: (query) => {
          const rows = query.state.data?.filter(leaves) ?? [];
          if (rows.some((row) => !isScheduled(row.sendAt))) return 1500;
          // Mail for later only needs a look now and then, and right after its time.
          const next = Math.min(...rows.map((row) => (row.sendAt?.getTime() ?? 0) - Date.now()));
          return rows.length ? Math.min(Math.max(next, 1500), 60_000) : false;
        },
      },
    ),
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
  return useMemo(
    () =>
      new Map(
        data?.flatMap((row) => (row.threadId && leaves(row) ? [[row.threadId, row] as const] : [])),
      ),
    [data],
  );
}
