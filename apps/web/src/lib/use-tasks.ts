import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { isActive } from "./agent";
import { openTask } from "./routes";
import { type Outgoing, type Task, type TaskRow, useTRPC, useTRPCClient } from "./trpc";

const SEEN = "seen-tasks";
type Seen = Record<string, number>;
function readSeen(): Seen | null {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? "null");
  } catch {
    return null;
  }
}
const finished = (task: Pick<TaskRow, "status">) =>
  task.status === "done" || task.status === "failed";

/** All tasks, looked at more often while something is going on. */
export function useAgent() {
  const trpc = useTRPC();
  return useQuery(
    trpc.agent.queryOptions(undefined, {
      refetchInterval: (query) => {
        const tasks = query.state.data?.tasks ?? [];
        if (tasks.some((t) => isActive(t.status))) return 2500;
        return tasks.some((t) => t.status === "asking" || t.status === "planned") ? 15_000 : 60_000;
      },
    }),
  );
}

/** Which tasks want something: an answer, or a look at what came out. */
export function useTasksForYou(open: string | null) {
  const { data } = useAgent();
  const [seen, setSeen] = useState(readSeen);
  const tasks = data?.tasks;
  useEffect(() => {
    if (!tasks) return;
    // On a new device everything that is there counts as seen. Only later results are news.
    const next: Seen = seen ? { ...seen } : {};
    for (const task of tasks)
      if (finished(task) && (!seen || task.id === open)) next[task.id] = task.updatedAt.getTime();
    if (seen && JSON.stringify(next) === JSON.stringify(seen)) return;
    const known = new Set(tasks.map((t) => t.id));
    const kept = Object.fromEntries(Object.entries(next).filter(([id]) => known.has(id)));
    if (seen && JSON.stringify(kept) === JSON.stringify(seen)) return;
    localStorage.setItem(SEEN, JSON.stringify(kept));
    setSeen(kept);
  }, [tasks, seen, open]);
  return useMemo(() => {
    const all = tasks ?? [];
    return {
      asking: all.filter((t) => t.status === "asking"),
      active: all.filter((t) => isActive(t.status)),
      news: seen ? all.filter((t) => finished(t) && (seen[t.id] ?? 0) < t.updatedAt.getTime()) : [],
    };
  }, [tasks, seen]);
}

/** One task, asked for every second while it works. */
export function useTask(id: string) {
  const trpc = useTRPC();
  return useQuery(
    trpc.task.queryOptions(
      { id },
      {
        refetchInterval: (query) => {
          const task = query.state.data;
          if (!task) return false;
          if (isActive(task.status)) return 1000;
          // Emails it planned keep leaving after it is done.
          return task.mail.some((m) => m.status === "queued" || m.status === "sending")
            ? 20_000
            : false;
        },
      },
    ),
  );
}

/** Everything a person can do with a task. The page shows it at once. */
export function useTaskActions() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const refresh = (id?: string) => {
    queryClient.invalidateQueries({ queryKey: trpc.agent.pathKey() });
    if (id) queryClient.invalidateQueries({ queryKey: trpc.task.queryKey({ id }) });
  };
  const change = (id: string, edit: (task: Task) => Partial<Task>) =>
    queryClient.setQueryData(trpc.task.queryKey({ id }), (task) =>
      task ? { ...task, ...edit(task) } : task,
    );
  const failed = (error: Error) => void toast(error.message);

  const start = useMutation({
    mutationFn: (input: Parameters<typeof client.startTask.mutate>[0]) =>
      client.startTask.mutate(input),
    onError: failed,
    // Whoever started it may close its form after this, once the task is what is open.
    onSuccess: ({ id }) => {
      refresh();
      return openTask(id);
    },
  });
  const say = useMutation({
    mutationFn: (input: { id: string; text: string; fileIds?: string[] }) =>
      client.sayToTask.mutate(input),
    onMutate: ({ id }) =>
      change(id, (task) => ({
        status: task.status === "working" ? "working" : "ready",
        error: null,
        events: task.events.map((event) =>
          event.call?.state === "waiting"
            ? { ...event, call: { ...event.call, state: "refused" as const } }
            : event,
        ),
      })),
    onError: failed,
    onSettled: (_data, _error, { id }) => refresh(id),
  });
  const answer = useMutation({
    mutationFn: ({
      task: _,
      ...input
    }: {
      task: string;
      id: string;
      yes: boolean;
      note?: string;
      secret?: string;
      limits?: { send?: number; trash?: number; without?: string[] };
    }) => client.answerCall.mutate(input),
    onError: failed,
    onSettled: (_data, _error, { task }) => refresh(task),
    onSuccess: (_data, { task: id, id: callId, yes }) =>
      change(id, (task) => {
        const events = task.events.map((event) =>
          event.call?.id === callId
            ? { ...event, call: { ...event.call, state: yes ? ("ready" as const) : "refused" } }
            : event,
        ) as Task["events"];
        const open = events.some((e) => e.call?.state === "waiting");
        return { events, status: open ? task.status : "ready" };
      }),
  });
  const stop = useMutation({
    mutationFn: (id: string) => client.stopTask.mutate({ id }),
    onMutate: (id) => change(id, () => ({ status: "stopped", writing: "" })),
    onError: failed,
    onSettled: (_data, _error, id) => refresh(id),
  });
  const remove = useMutation({
    mutationFn: (id: string) => client.removeTask.mutate({ id }),
    onError: failed,
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: trpc.task.queryKey({ id }) });
      refresh();
    },
  });
  const undo = useMutation({
    mutationFn: (id: string) => client.undoTask.mutate({ id }),
    onError: failed,
    // It may have touched mail, drafts, rules and more, so everything is asked for again.
    onSettled: () => queryClient.invalidateQueries(),
  });
  return { start, say, answer, stop, remove, undo };
}

/**
 * The emails of an approval as they are now. People change one, or leave one out, before they say
 * yes, and what is sent is the draft and not the picture of it.
 */
export function useBatch(callId: string) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const { data: rows, isFetchedAfterMount } = useQuery(
    trpc.outgoing.queryOptions({}, { refetchOnMount: "always" }),
  );
  const leftOutKey = ["left-out", callId];
  const { data: leftOut = [] } = useQuery<string[]>({
    queryKey: leftOutKey,
    queryFn: () => queryClient.getQueryData<string[]>(leftOutKey) ?? [],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const drafts = useMemo(() => new Map(rows?.map((row) => [row.id, row])), [rows]);
  // A list from before these were written does not have them yet, and it stops at 200. Only a new
  // list with room left can say that a draft is gone.
  const complete = Boolean(isFetchedAfterMount && rows && rows.length < 200);
  const isOut = (id: string) => leftOut.includes(id) || (complete && !drafts.has(id));

  const setLeftOut = (edit: (ids: string[]) => string[]) =>
    queryClient.setQueryData<string[]>(leftOutKey, (ids) => edit(ids ?? []));
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
    queryClient.invalidateQueries({ queryKey: trpc.draft.pathKey() });
  };
  const leaveOut = async (id: string) => {
    const draft: Outgoing | undefined = drafts.get(id);
    setLeftOut((ids) => [...ids, id]);
    try {
      await client.discardDraft.mutate({ id });
      toast("Left out. Its draft is deleted.", {
        duration: 8000,
        ...(draft && {
          action: {
            label: "Undo",
            onClick: async () => {
              const { mailboxId, threadId, to, cc, bcc, subject, html, track, files } = draft;
              await client.saveDraft
                .mutate({
                  id,
                  mailboxId,
                  threadId,
                  to,
                  cc,
                  bcc,
                  subject,
                  html,
                  track,
                  fileIds: files.map((f) => f.id),
                })
                .then(() => setLeftOut((ids) => ids.filter((other) => other !== id)))
                .catch(() => toast("That draft could not be brought back."));
              refresh();
            },
          },
        }),
      });
    } catch {
      setLeftOut((ids) => ids.filter((other) => other !== id));
      toast("That email was not left out. Try again.");
    }
    refresh();
  };
  return { drafts, isOut, leaveOut };
}

/** One email as it is now. The list of drafts is short, so an older one is asked for by itself. */
export function useDraft(id: string, known: Outgoing | undefined) {
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.draft.queryOptions({ id }, { enabled: !known && Boolean(id), staleTime: 5000 }),
  );
  return known ?? data;
}
