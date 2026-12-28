import { ArrowLeft } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { coming, peopleNames, planTime, plural, recently, shortTime } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC, useTRPCClient } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { Act, Acts } from "../../mail/answer";
import { Options } from "../../mail/controls";
import { Side, useDesk } from "../../mail/desk";
import { MailboxTag } from "../../mail/mailbox";
import { LaterMenu } from "../../mail/send-button";
import { ListSkeleton } from "../../mail/thread-list";
import { type FollowUpRow, useFollowUpActions } from "./use-followups";
import { isGood, modeName, resultWords, stepText, stepTime } from "./words";

/** Its own page. `part` is the one that is open, which matters on a phone. */
export function FollowupsPage({ part }: { part: string | null }) {
  const trpc = useTRPC();
  const { scope, view } = useDesk();
  const { data, isPending, isError, refetch } = useQuery(
    trpc.followups.list.queryOptions(scope, { refetchInterval: 15_000 }),
  );
  const [picked, setPicked] = useState<string | null>(part);
  useEffect(() => {
    if (part) setPicked(part);
  }, [part]);
  const groups = [
    { name: "Waiting for you", rows: data?.waiting ?? [] },
    { name: "Coming up", rows: data?.coming ?? [] },
    { name: "Finished", rows: data?.finished ?? [] },
  ].filter((group) => group.rows.length);
  const rows = groups.flatMap((group) => group.rows);
  const index = Math.max(
    0,
    rows.findIndex((r) => r.id === picked),
  );
  const current = rows[index];
  const to = (i: number) => setPicked(rows[Math.max(0, Math.min(rows.length - 1, i))]?.id ?? null);
  useKeys(
    view.kind === "context"
      ? {
          j: () => to(index + 1),
          ArrowDown: () => to(index + 1),
          k: () => to(index - 1),
          ArrowUp: () => to(index - 1),
        }
      : {},
    1,
  );

  if (isPending) return <ListSkeleton />;
  if (isError)
    return (
      <div className="grid justify-items-start gap-4 p-7">
        <h1 className="flare text-2xl">Follow-ups did not load</h1>
        <button type="button" className="btn btn-go" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  if (!current)
    return (
      <div className="column grid justify-items-start gap-4 pt-10">
        <h1 className="flare text-3xl">Nothing is being followed up</h1>
        <p className="max-w-[60ch] text-lg text-pretty text-soft">
          Pick a plan under "If nobody answers" while you write, or open a sent email and start one
          there. You can also let it start by itself.
        </p>
        <span className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-go" onClick={() => go("sent")}>
            Look at sent mail
          </button>
          <button
            type="button"
            className="btn btn-line"
            onClick={() => go("settings", "followups")}
          >
            Settings
          </button>
        </span>
      </div>
    );
  const open = part ? rows.find((r) => r.id === part) : undefined;
  return (
    <div className="h-full overflow-y-auto">
      {open && (
        <div className="flex min-h-full flex-col px-5 pt-3 wide:hidden">
          <button
            type="button"
            className="btn btn-text -ml-2.5 self-start px-2.5"
            onClick={() => go("followups")}
          >
            <ArrowLeft size={16} aria-hidden="true" /> Follow-ups
          </button>
          <Detail key={open.id} run={open} />
        </div>
      )}
      <div className={clsx("pt-4 pb-10 pl-2 wide:pl-4", open && "max-wide:hidden")}>
        <div className="flex items-center gap-2 pr-4 pl-3 wide:pl-8">
          <h1 className="flare text-2xl max-wide:sr-only">Follow-ups</h1>
          <button
            type="button"
            className="btn btn-text ml-auto"
            onClick={() => go("settings", "followups")}
          >
            Plans and settings
          </button>
        </div>
        {groups.map((group) => (
          <section key={group.name} aria-label={group.name}>
            <div className="flex min-h-9 items-end gap-3 px-3 pt-4 pb-1 wide:pl-8">
              <h2 className="text-sm text-soft">{group.name}</h2>
              {group.name === "Waiting for you" && <SendAll rows={group.rows} />}
            </div>
            <ul>
              {group.rows.map((run) => (
                <Row
                  key={run.id}
                  run={run}
                  current={run.id === current.id}
                  onPick={() => {
                    setPicked(run.id);
                    go("followups", run.id, { replace: Boolean(part) });
                  }}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <Side>
        <div className="flex min-h-0 flex-1 flex-col max-wide:hidden">
          <Detail key={current.id} run={current} side keys={view.kind === "context"} />
        </div>
      </Side>
    </div>
  );
}

/** Only for the ones that can go as they are. It asks once more, because many leave together. */
function SendAll({ rows }: { rows: FollowUpRow[] }) {
  const client = useTRPCClient();
  const { refresh } = useFollowUpActions();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ready = rows.filter((r) => r.state === "asking" && !r.note && !r.mail?.note);
  if (ready.length < 2) return null;
  const send = async () => {
    setBusy(true);
    let sent = 0;
    for (const { id } of ready)
      await client.followups.send.mutate({ id }).then(
        () => sent++,
        () => {},
      );
    setBusy(false);
    setAsked(false);
    refresh();
    toast(`${plural(sent, "follow-up")} on the way`);
  };
  if (!asked)
    return (
      <button
        type="button"
        className="link text-sm pointer-coarse:min-h-11"
        onClick={() => setAsked(true)}
      >
        Send all {ready.length}
      </button>
    );
  return (
    <span className="flex flex-wrap items-center gap-1 text-sm">
      Send {ready.length} emails now?
      <button
        type="button"
        className="btn btn-go h-8! pointer-coarse:h-11!"
        disabled={busy}
        onClick={send}
      >
        {busy ? "Sending" : "Send them"}
      </button>
      <button
        type="button"
        className="btn btn-text h-8! pointer-coarse:h-11!"
        onClick={() => setAsked(false)}
      >
        Not yet
      </button>
    </span>
  );
}

/** What the row says about time or how it went. */
function told(run: FollowUpRow) {
  if (run.state === "finished") return resultWords(run);
  if (run.state === "drafted") return "In Drafts";
  if (run.state === "asking") return run.note || run.mail?.note ? "Needs a look" : "Ready";
  if (run.state === "queued")
    return run.mail?.sendAt ? `Leaves ${coming(run.mail.sendAt)}` : "On its way";
  return run.dueAt ? planTime(run.dueAt) : "";
}

function Row({ run, current, onPick }: { run: FollowUpRow; current: boolean; onPick: () => void }) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const finished = run.state === "finished";
  const number = Math.min(run.step + 1, run.steps.length);
  return (
    <li
      ref={row}
      className={clsx(
        "scroll-my-2 rounded-l-lg",
        current ? "wide:field max-wide:mr-2 max-wide:rounded-lg" : "mr-2 rounded-lg hover:bg-hover",
      )}
    >
      <button
        type="button"
        aria-current={current || undefined}
        onClick={onPick}
        className={clsx(
          "grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 rounded-md py-2.5 pr-4 pl-3 text-left -outline-offset-2 wide:pl-8",
          current && "wide:pr-8",
        )}
      >
        <span className="truncate font-medium">{run.subject}</span>
        <span
          className={clsx(
            "max-w-[16rem] truncate text-right text-sm",
            run.state === "asking" || (finished && isGood(run.result))
              ? "font-semibold"
              : "text-soft",
            finished && run.result === "failed" && "font-semibold text-ember",
          )}
        >
          {told(run)}
        </span>
        <span className="truncate text-soft">
          <MailboxTag id={run.mailboxId} className="mr-1.5" />
          {peopleNames(run.people)}
        </span>
        <span className="text-right text-sm text-soft">
          {finished
            ? run.finishedAt && shortTime(run.finishedAt)
            : `${run.planName}, ${number} of ${run.steps.length}`}
        </span>
      </button>
    </li>
  );
}

const decisions = [
  ["ask", "Ask me"],
  ["draft", "In Drafts"],
  ["send", "Send it"],
] as const;

/** One plan at work, whole: what was sent, what waits, and what comes next. */
function Detail({ run, side, keys }: { run: FollowUpRow; side?: boolean; keys?: boolean }) {
  const { skip, stop, change, send } = useFollowUpActions();
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const [text, setText] = useState(run.mail?.text ?? "");
  const [subject, setSubject] = useState(run.mail?.subject ?? "");
  const [moving, setMoving] = useState(false);
  const written = run.mail?.text ?? "";
  // Written again in the meantime, for example after an out of office reply.
  useEffect(() => {
    setText(written);
  }, [written]);
  const asking = run.state === "asking" && run.mail?.state === "ready";
  const newSubject = Boolean(run.steps[run.step]?.subject);
  const dirty = text.trim() !== written.trim() || subject.trim() !== run.mail?.subject;
  const keep = () => {
    if (!asking || !dirty || !text.trim() || !subject.trim()) return;
    change.mutate({ id: run.id, text, subject });
  };
  const sendIt = () =>
    asking && text.trim() && !send.isPending && send.mutate({ id: run.id, text, subject });
  const openIt = () => {
    queryClient.prefetchQuery(trpc.thread.queryOptions({ id: run.threadId }));
    go("sent", run.threadId);
  };
  const over = run.state === "finished";
  const movable = run.state === "running" || run.state === "asking";
  useKeys(
    keys
      ? {
          Enter: asking && sendIt,
          o: openIt,
          l: movable && run.step < run.steps.length && (() => setMoving(true)),
          "#": !over && (() => stop.mutate({ ids: [run.id] })),
        }
      : {},
    1,
  );
  const ahead = run.steps.slice(run.state === "running" ? run.step : run.step + 1);
  const first = run.steps.length - ahead.length;
  return (
    <>
      <div
        className={clsx("min-h-0 flex-1 overflow-y-auto", side ? "px-10 pt-6 pb-6" : "pt-2 pb-6")}
      >
        <p className="text-soft">
          To <span className="font-semibold text-ink">{peopleNames(run.people)}</span>, first email{" "}
          {recently(run.startedAt)}
        </p>
        <h2 className="mt-1 text-xl font-semibold text-balance">{run.subject}</h2>
        {(run.note ?? run.mail?.note) && !over && (
          <p className="mt-3 font-medium text-pretty">{run.note ?? run.mail?.note}</p>
        )}
        {over && <p className="mt-3 text-lg font-semibold">{resultWords(run)}</p>}
        {over && run.note && run.result !== "blocked" && run.result !== "stopped" && (
          <p className="text-soft">{run.note}</p>
        )}

        {asking && (
          <div className="sheet mt-5 rounded-lg px-4 pt-3 pb-3 shadow-sheet">
            <p className="font-semibold">
              Follow-up {run.step + 1} of {run.steps.length}
            </p>
            {newSubject && (
              <input
                aria-label="Subject"
                className="mt-2 h-11 w-full border-b bg-transparent text-lg font-semibold outline-none"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                onBlur={keep}
              />
            )}
            <textarea
              aria-label="Text of the follow-up"
              className="letter mt-2 field-sizing-content min-h-32 w-full resize-none bg-transparent outline-none"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onBlur={keep}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  sendIt();
                } else if (event.key === "Escape") {
                  event.stopPropagation();
                  event.currentTarget.blur();
                }
              }}
            />
            <div className="mt-3 flex flex-wrap gap-1">
              <button
                type="button"
                className="btn btn-go px-4"
                disabled={!text.trim() || send.isPending}
                onClick={sendIt}
              >
                Send
                {side && (
                  <span aria-hidden="true" className="key opacity-80">
                    Enter
                  </span>
                )}
              </button>
              <button
                type="button"
                className="btn btn-text"
                onClick={() => skip.mutate({ id: run.id })}
              >
                Leave this one out
              </button>
            </div>
          </div>
        )}
        {run.state === "drafted" && (
          <p className="mt-4">
            <button
              type="button"
              className="link pointer-coarse:min-h-11"
              onClick={() => go("drafts")}
            >
              Open Drafts
            </button>
          </p>
        )}
        {run.state === "queued" && run.mail && (
          <div className="mt-5">
            <p className="font-semibold">
              {run.mail.sendAt ? `Leaves ${coming(run.mail.sendAt)}` : "On its way"}
            </p>
            <p className="letter mt-2 whitespace-pre-wrap">{run.mail.text}</p>
          </div>
        )}

        {run.past.length > 0 && (
          <section className="mt-7">
            <h3 className="font-semibold">So far</h3>
            <ol className="mt-1.5 grid gap-2.5">
              {run.past.map((mail) => (
                <li key={mail.step}>
                  {mail.state === "sent" ? (
                    <details>
                      <summary className="pointer-coarse:py-2">
                        Follow-up {mail.step + 1} sent {recently(mail.at)}
                      </summary>
                      <p className="letter mt-1.5 border-l pl-4 whitespace-pre-wrap text-soft">
                        {mail.text}
                      </p>
                    </details>
                  ) : (
                    <span className="text-soft">
                      Follow-up {mail.step + 1} left out. {mail.note}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </section>
        )}
        {!over && ahead.length > 0 && (
          <section className="mt-7">
            <h3 className="font-semibold">Next</h3>
            <ol className="mt-1.5 grid gap-2.5">
              {ahead.map((step, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: steps keep their place in a plan at work
                <li key={i}>
                  <span className="font-medium">
                    {i === 0 && run.state === "running" && run.dueAt
                      ? `${planTime(run.dueAt)}${step.when === "unanswered" ? "" : stepTime(step, 1).replace(/^[^,]*/, "")}`
                      : stepTime(step, first + i)}
                  </span>
                  <span className="block text-pretty text-soft">{stepText(step)}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
        {!over && (
          <section className="mt-7">
            <h3 className="mb-1.5 font-semibold">When one is due</h3>
            <Options
              label="When one is due"
              options={decisions}
              value={run.mode}
              onChange={(mode) => change.mutate({ id: run.id, mode })}
            />
            <p className="mt-1.5 text-sm text-soft">{modeName[run.mode]}</p>
          </section>
        )}
      </div>
      <Acts>
        <Act name="Open" keys="O" onClick={openIt} />
        {movable && run.step < run.steps.length && (
          <LaterMenu
            open={moving}
            onOpenChange={setMoving}
            current={run.dueAt}
            title="Follow up"
            onPick={(dueAt) => change.mutate({ id: run.id, dueAt })}
          >
            <Act name="Another day" keys="L" />
          </LaterMenu>
        )}
        {run.state === "running" && run.step < run.steps.length && (
          <Act name="Leave one out" onClick={() => skip.mutate({ id: run.id })} />
        )}
        {!over && <Act name="Stop" keys="#" onClick={() => stop.mutate({ ids: [run.id] })} />}
      </Acts>
    </>
  );
}
