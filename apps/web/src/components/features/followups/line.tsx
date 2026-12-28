import { Menu } from "@base-ui/react/menu";
import { ArrowBendUpRight, CaretDown } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { coming } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useIsOn } from "@/lib/use-features";
import { useDesk } from "../../mail/desk";
import { LaterMenu } from "../../mail/send-button";
import { useFollowUpActions, usePlans } from "./use-followups";
import { modeName, resultWords, stepTime } from "./words";

/** Whether a plan is at work here, so nothing else has to promise a nudge. */
export function useHasPlan(threadId: string) {
  const trpc = useTRPC();
  const on = useIsOn("followups");
  const { data } = useQuery(
    trpc.followups.forThread.queryOptions({ threadId }, { enabled: on, refetchInterval: 30_000 }),
  );
  return on && Boolean(data?.run && data.run.state !== "finished");
}

/** What is planned for a conversation in case nobody answers, and a way to change it. */
export function FollowUpLine({
  threadId,
  className = "",
  history,
}: {
  threadId: string;
  className?: string;
  /** Also says how an earlier plan ended. */
  history?: boolean;
}) {
  const trpc = useTRPC();
  const on = useIsOn("followups");
  const { data } = useQuery(
    trpc.followups.forThread.queryOptions({ threadId }, { enabled: on, refetchInterval: 30_000 }),
  );
  const { skip, stop, change } = useFollowUpActions();
  const [moving, setMoving] = useState(false);
  if (!on || !data) return null;
  const { run, canStart } = data;
  if (!run || run.state === "finished") {
    const ended = run && (history || canStart);
    if (!ended && !canStart) return null;
    return (
      <div className={className}>
        {ended && <p className="text-soft">Follow-ups: {resultWords(run).toLowerCase()}.</p>}
        {canStart && <StartMenu threadId={threadId} again={Boolean(run)} />}
      </div>
    );
  }
  const stopIt = (
    <button type="button" className="link" onClick={() => stop.mutate({ ids: [run.id] })}>
      Stop
    </button>
  );
  const links = "mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 pointer-coarse:*:min-h-11";
  if (run.state === "asking" || run.state === "drafted")
    return (
      <div className={className}>
        <p className="font-semibold">
          {run.state === "asking" ? "A follow-up is ready." : "A follow-up is in your drafts."}
        </p>
        <p className={links}>
          <button
            type="button"
            className="link"
            onClick={() => (run.state === "asking" ? go("followups", run.id) : go("drafts"))}
          >
            Read it
          </button>
          {stopIt}
        </p>
      </div>
    );
  const step = run.steps[run.step];
  return (
    <div className={className}>
      <p>
        <span className="font-semibold">
          {run.state === "queued" && run.mail?.sendAt
            ? `A follow-up leaves ${coming(run.mail.sendAt)}.`
            : step && run.dueAt
              ? `Follow-up ${run.step + 1} of ${run.steps.length} ${coming(run.dueAt)}, if nobody answers.`
              : "The last follow-up has gone out."}
        </span>{" "}
        {run.note ?? (step && modeName[run.mode])}
      </p>
      <p className={links}>
        {run.state === "running" && step && (
          <>
            <LaterMenu
              open={moving}
              onOpenChange={setMoving}
              current={run.dueAt}
              title="Follow up"
              onPick={(dueAt) => change.mutate({ id: run.id, dueAt })}
            >
              <button type="button" className="link">
                Another day
              </button>
            </LaterMenu>
            <button type="button" className="link" onClick={() => skip.mutate({ id: run.id })}>
              Leave this one out
            </button>
          </>
        )}
        {stopIt}
        <button type="button" className="link" onClick={() => go("followups", run.id)}>
          Show the plan
        </button>
      </p>
    </div>
  );
}

function StartMenu({ threadId, again }: { threadId: string; again: boolean }) {
  const plans = usePlans();
  const { start } = useFollowUpActions();
  if (!plans) return null;
  return (
    <Menu.Root>
      <Menu.Trigger
        className="btn btn-text -ml-1.5 h-8! px-1.5! pointer-coarse:h-11!"
        disabled={start.isPending}
      >
        <ArrowBendUpRight size={16} aria-hidden="true" />
        {again ? "Follow up again" : "Follow up if nobody answers"}
        <CaretDown size={11} weight="bold" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="start" collisionPadding={12} className="z-50">
          <Menu.Popup className="popup max-w-[min(22rem,92vw)]">
            {plans.map((plan) => (
              <Menu.Item
                key={plan.id}
                className="popup-item"
                onClick={() => start.mutate({ threadId, planId: plan.id })}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{plan.name}</span>
                  <span className="block truncate text-sm text-soft">
                    {plan.steps[0] && stepTime(plan.steps[0], 0)}
                    {plan.steps.length > 1 && `, then ${plan.steps.length - 1} more`}
                  </span>
                </span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** In a list of sent mail: this one is being followed up. */
export function FollowUpMark({ threadId }: { threadId: string }) {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const on = useIsOn("followups");
  const { data } = useQuery(
    trpc.followups.running.queryOptions(scope, { enabled: on, refetchInterval: 60_000 }),
  );
  const run = on && data?.find((r) => r.threadId === threadId);
  if (!run) return null;
  const words =
    run.state === "asking"
      ? "A follow-up waits for you"
      : run.dueAt
        ? `Follow-up ${coming(run.dueAt)}`
        : "Being followed up";
  return (
    <span title={words} className="shrink-0 self-center">
      <ArrowBendUpRight
        size={14}
        weight={run.state === "asking" ? "bold" : "regular"}
        aria-hidden="true"
      />
      <span className="sr-only">{words}</span>
    </span>
  );
}

/** On Today, only when something waits for a yes. */
export function FollowUpsWaiting({ className }: { className?: string }) {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const on = useIsOn("followups");
  const { data } = useQuery(
    trpc.followups.running.queryOptions(scope, { enabled: on, refetchInterval: 60_000 }),
  );
  const waiting = (on && data?.filter((r) => r.state === "asking").length) || 0;
  if (!waiting) return null;
  return (
    <p className={className}>
      <button
        type="button"
        className="link pointer-coarse:min-h-11"
        onClick={() => go("followups")}
      >
        {waiting === 1
          ? "A follow-up waits for your yes"
          : `${waiting} follow-ups wait for your yes`}
      </button>
    </p>
  );
}
