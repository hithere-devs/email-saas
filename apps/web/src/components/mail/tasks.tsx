import clsx from "clsx";
import { useEffect, useRef } from "react";
import { isActive } from "@/lib/agent";
import { recently } from "@/lib/format";
import { go, openTask } from "@/lib/routes";
import type { TaskRow } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { useAgent } from "@/lib/use-tasks";
import { Side, useDesk } from "./desk";
import { Pulse, stateOf } from "./task";
import { TellForm } from "./tell";
import { ListSkeleton } from "./thread-list";

/** Everything the agent was asked to do, with what waits for the person first. */
export function Tasks({ open, news }: { open: string | null; news: TaskRow[] }) {
  const { view, open: show } = useDesk();
  const { data, isPending, isError, refetch } = useAgent();
  const tasks = data?.tasks ?? [];
  const planned = tasks
    .filter((task) => task.status === "planned")
    .sort((a, b) => (a.startAt?.getTime() ?? 0) - (b.startAt?.getTime() ?? 0));
  const groups = [
    { name: "Needs your answer", tasks: tasks.filter((task) => task.status === "asking") },
    { name: "Working", tasks: tasks.filter((task) => isActive(task.status)) },
    { name: "Planned", tasks: planned },
    {
      name: "Earlier",
      tasks: tasks.filter((task) => ["done", "failed", "stopped"].includes(task.status)),
    },
  ].filter((group) => group.tasks.length);
  const rows = groups.flatMap((group) => group.tasks);
  const at = rows.findIndex((task) => task.id === open);
  const step = (by: 1 | -1) => {
    const next = rows[at < 0 ? 0 : at + by];
    if (next) openTask(next.id, { replace: at >= 0 });
  };
  useKeys(
    view.kind === "context" || view.kind === "task"
      ? {
          j: () => step(1),
          ArrowDown: () => step(1),
          k: () => step(-1),
          ArrowUp: () => step(-1),
        }
      : {},
    1,
  );

  if (isPending) return <ListSkeleton />;
  if (isError && !data)
    return (
      <div className="grid justify-items-start gap-4 p-7">
        <h1 className="flare text-2xl">Your tasks did not load</h1>
        <button type="button" className="btn btn-go" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  return (
    <div className="h-full overflow-y-auto">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2 px-5 pt-6 pb-3 wide:pr-8 wide:pl-12">
        <div className="min-w-0 flex-1 basis-[20rem]">
          <h1 className="flare text-3xl max-wide:sr-only">Tasks</h1>
          <p className="mt-2 max-w-[58ch] text-pretty text-soft">
            Work you gave to the agent. It goes on when you close this page, and waits for you when
            it needs a decision.{" "}
            <button type="button" className="link text-ink" onClick={() => go("settings", "agent")}>
              What it may do and knows
            </button>
          </p>
        </div>
        <button
          type="button"
          className={clsx("btn btn-line", !open && "wide:hidden")}
          onClick={() => show({ kind: "tell" })}
        >
          New task
        </button>
      </div>
      <div className="pb-10 pl-2 wide:pl-4">
        {groups.map((group) => (
          <section key={group.name}>
            <h2 className="px-3 pt-4 pb-1 text-sm text-soft wide:pl-8">{group.name}</h2>
            <ul>
              {group.tasks.map((task) => (
                <Row
                  key={task.id}
                  task={task}
                  current={task.id === open}
                  fresh={news.some((other) => other.id === task.id)}
                />
              ))}
            </ul>
          </section>
        ))}
        {!rows.length && (
          <p className="max-w-[52ch] px-3 pt-3 text-lg text-pretty wide:pl-8">
            Nothing here yet. Say what you want done in the search line, or in the form for a new
            task.
          </p>
        )}
      </div>
      <Side>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6 max-wide:hidden">
          <h2 className="flare mb-3 px-4 text-2xl">New task</h2>
          <TellForm />
        </div>
      </Side>
    </div>
  );
}

function Row({ task, current, fresh }: { task: TaskRow; current: boolean; fresh: boolean }) {
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) item.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const loud = task.status === "asking" || fresh;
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
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 rounded-md py-3 text-left -outline-offset-2"
        onClick={() => openTask(task.id, { replace: current })}
      >
        <span
          className={clsx("flex min-w-0 items-center gap-2.5 text-lg", loud && "font-semibold")}
        >
          {isActive(task.status) && <Pulse />}
          <span className="truncate">{task.title}</span>
        </span>
        <span className="text-sm text-soft">{recently(task.updatedAt)}</span>
        {/* The heading above says it for the ones that work or wait for an answer. */}
        {!isActive(task.status) && task.status !== "asking" && (
          <span
            className={clsx(
              "col-span-2",
              task.status === "failed" ? "font-medium text-ember" : "text-soft",
            )}
          >
            {stateOf(task)}
            {fresh && ". You haven't looked at it yet"}
          </span>
        )}
      </button>
    </li>
  );
}
