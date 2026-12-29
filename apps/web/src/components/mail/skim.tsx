import { Check } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { peopleNames, personName, plural, shortTime } from "@/lib/format";
import { isReal, serviceName } from "@/lib/mail-service";
import { go } from "@/lib/routes";
import { type ThreadRow, useTRPC, useTRPCClient } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { useThreadActions } from "@/lib/use-thread-actions";
import { Act, Acts } from "./answer";
import { Side, useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { AsideButton } from "./notices";

/** The mail nobody is waiting on, read as summaries and cleared in one go. */
export function Skim({
  rows,
  progress,
  onBack,
  onLeave,
}: {
  rows: ThreadRow[];
  progress: React.ReactNode;
  onBack: () => void;
  onLeave: () => void;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const { handle, unhandle, view, boxOf } = useDesk();
  const act = useThreadActions();
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const finished = rows.filter((row) => !kept.has(row.id));
  const real = [...new Set(rows.map((row) => row.mailboxId))].map(boxOf).filter(isReal);
  const names = [...new Set(real.map(serviceName))];
  const there = names.length === 1 ? `in ${names[0]}` : "at your mail services";
  const whereTheyGo = !real.length
    ? "They move to Done, where you can still find them."
    : real.every((box) => box.archiveOnDone)
      ? `They move to Done here and are archived ${there}, where you can still find them.`
      : real.some((box) => box.archiveOnDone)
        ? `They move to Done here. They are marked read ${there}, or archived where you chose that.`
        : `They move to Done here. They stay in the inbox ${there}, marked read.`;

  const keep = (id: string) =>
    setKept((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const clearAll = () => {
    for (const row of rows) handle(row, kept.has(row.id) ? "kept" : "done");
    act(
      finished.map((row) => row.id),
      { status: "done", unread: false },
      `Marked ${finished.length} done`,
      () => {
        for (const row of rows) unhandle(row.id);
      },
    );
  };
  const stop = useMutation({
    mutationFn: async (row: ThreadRow) => {
      const sender = row.people[0];
      if (!sender) throw new Error("There is no sender to make a rule for.");
      const same = rows.filter(
        (other) => other.people[0]?.address === sender.address && other.mailboxId === row.mailboxId,
      );
      const text = `Mark mail from ${personName(sender)} done`;
      const saved = await client.saveRule.mutate({
        text,
        fromAddress: sender.address,
        action: { status: "done" },
        applyTo: same.map((other) => other.id),
        mailboxId: row.mailboxId,
      });
      return { rule: saved.id, text, same, name: personName(sender) };
    },
    onSuccess: ({ rule, text, same, name }) => {
      for (const row of same) handle(row, "done");
      const refresh = () => {
        for (const key of [
          trpc.today.pathKey(),
          trpc.autopilot.pathKey(),
          trpc.counts.pathKey(),
          trpc.threads.pathKey(),
        ])
          queryClient.invalidateQueries({ queryKey: key });
      };
      refresh();
      toast(`Mail from ${name} will go straight to Done`, {
        duration: 8000,
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              await client.deleteRule.mutate({ id: rule });
              // Undone through the log, so it also says there that this no longer applies.
              const { activity } = await client.autopilot.query();
              const mine = activity.filter(
                (entry) =>
                  !entry.undone &&
                  entry.text.includes(text) &&
                  same.some((row) => row.id === entry.threadId),
              );
              for (const { id } of mine) await client.undoActivity.mutate({ id });
              for (const row of same) unhandle(row.id);
            } catch {
              toast("That was not fully undone. Check your rules on the Agent page.");
            }
            refresh();
          },
        },
      });
    },
    onError: (error) => toast(error.message),
  });

  const at = Math.min(cursor, rows.length - 1);
  const down = () => (at < rows.length - 1 ? setCursor(at + 1) : onLeave());
  const up = () => (at > 0 ? setCursor(at - 1) : onBack());
  useKeys(
    view.kind === "context"
      ? {
          j: down,
          ArrowDown: down,
          k: up,
          ArrowUp: up,
          ArrowLeft: onBack,
          ArrowRight: onLeave,
          x: () => rows[at] && keep(rows[at].id),
          o: () => rows[at] && go("today", rows[at].id),
          Enter: finished.length ? clearAll : onLeave,
        }
      : {},
    1,
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="column arrive pt-5 pb-14">
        {progress}
        <h1 className="flare text-3xl">Nobody needs you for these</h1>
        {(["read", "rest"] as const).map((lane) => {
          const inLane = rows.filter((row) => row.lane === lane);
          if (!inLane.length) return null;
          return (
            <section key={lane} className="mt-7">
              <h2 className="border-b pb-1.5 text-sm text-soft">
                {lane === "read" ? "Worth knowing" : "Newsletters and offers"}
              </h2>
              <ul>
                {inLane.map((row) => (
                  <SkimRow
                    key={row.id}
                    row={row}
                    current={rows[at]?.id === row.id}
                    kept={kept.has(row.id)}
                    stopping={stop.isPending && stop.variables?.id === row.id}
                    onKeep={() => keep(row.id)}
                    onStop={() => stop.mutate(row)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <Side>
        <div className="grid justify-items-start gap-3 overflow-y-auto px-4 pt-3 wide:flex-1 wide:content-start wide:px-10 wide:pt-14">
          <button
            type="button"
            className="btn btn-go h-11 px-5 text-lg"
            onClick={finished.length ? clearAll : onLeave}
          >
            {finished.length ? `Mark ${finished.length} done` : "Keep them all"}
            <span aria-hidden="true" className="key opacity-80 max-wide:hidden">
              Enter
            </span>
          </button>
          <p className="text-soft">
            {kept.size > 0
              ? `${plural(kept.size, "message")} you unticked ${kept.size === 1 ? "stays" : "stay"} where ${kept.size === 1 ? "it is" : "they are"}. The rest move to Done.`
              : `${whereTheyGo} Untick any you want to keep.`}
          </p>
        </div>
        <Acts>
          <Act
            name={rows[at] && kept.has(rows[at].id) ? "Don't keep" : "Keep"}
            keys="X"
            onClick={() => rows[at] && keep(rows[at].id)}
          />
          <Act name="Open" keys="O" onClick={() => rows[at] && go("today", rows[at].id)} />
          <Act name="Leave them all" onClick={onLeave} />
          <AsideButton />
        </Acts>
      </Side>
    </div>
  );
}

function SkimRow({
  row,
  current,
  kept,
  stopping,
  onKeep,
  onStop,
}: {
  row: ThreadRow;
  current: boolean;
  kept: boolean;
  stopping: boolean;
  onKeep: () => void;
  onStop: () => void;
}) {
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) item.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const summary = row.summary ?? row.snippet;
  return (
    <li
      ref={item}
      className={clsx(
        "group -mx-2 grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-start gap-x-2 rounded-md px-2 py-2.5",
        current ? "bg-hover" : "hover:bg-hover",
      )}
    >
      <label className="grid size-6 cursor-pointer place-items-center">
        <input
          type="checkbox"
          className="peer sr-only"
          checked={!kept}
          onChange={onKeep}
          aria-label={`Mark ${row.subject} done`}
        />
        <span className="grid size-4 place-items-center rounded-sm border border-soft peer-checked:border-go peer-checked:bg-go peer-checked:text-on-go peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink">
          {!kept && <Check size={11} weight="bold" />}
        </span>
      </label>
      <button
        type="button"
        className="min-w-0 rounded-sm text-left"
        onClick={() => go("today", row.id)}
      >
        <span className="block text-pretty">
          <span className="font-semibold">{row.subject}</span>
          <span className="ml-2 text-soft">
            {peopleNames(row.people)}, {shortTime(row.lastMessageAt)}
          </span>
          <MailboxTag id={row.mailboxId} className="ml-2" />
        </span>
        {summary && <span className="mt-0.5 block text-pretty text-soft">{summary}</span>}
      </button>
      {row.lane === "rest" && (
        <button
          type="button"
          className="btn btn-text -my-1 px-2 text-sm hover:bg-line!"
          title={`Send mail from ${peopleNames(row.people)} straight to Done from now on`}
          disabled={stopping}
          onClick={onStop}
        >
          {stopping ? "Stopping" : "Stop these"}
        </button>
      )}
    </li>
  );
}
