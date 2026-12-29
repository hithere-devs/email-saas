import { Plus } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { plural } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { MoreChoices, Options, Setting, Stepper, SwitchSetting } from "../../mail/controls";
import { useDesk } from "../../mail/desk";
import {
  AddressList,
  Group,
  HourSelect,
  MailboxesField,
  NumberField,
  Several,
  Ways,
} from "../fields";
import { newPlan, PlanEditor } from "./plan-editor";
import type { Plan } from "./use-followups";
import { stepText, stepTime } from "./words";

const modes = [
  [
    "ask",
    "Ask me first",
    "The text is ready when its day comes. You read it and say yes, change it or leave it out.",
  ],
  [
    "draft",
    "Put it in Drafts",
    "It waits there, in the conversation, until you send it or throw it away.",
  ],
  [
    "send",
    "Send it by itself",
    "It leaves without you. It waits for you after all when it has a gap to fill in, when the AI does not answer, or when its day has long passed.",
  ],
] as const;
const starts = [
  ["never", "Only when I choose it", "Pick a plan while you write, or later on the Sent page."],
  [
    "agent",
    "Mail the agent sends to several people",
    "Each person gets their own follow-ups, when a task writes to three people or more.",
  ],
  [
    "new",
    "First emails to someone new",
    "People you never wrote with before, from any of your mailboxes.",
  ],
  ["all", "Everything I send", "You can still say no for a single email."],
] as const;
const weekdays = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [7, "Sun"],
] as const;

/** Everything that can be chosen about it. Shown under its switch, also while it is off. */
export function FollowupsSettings() {
  const { feature, set } = useFeature("followups");
  const { boxes } = useDesk();
  if (!feature) return null;
  const s = feature.settings;
  return (
    <>
      <Group title="When one is due">
        <Ways
          label="When one is due"
          ways={modes}
          value={s.mode}
          onChange={(mode) => set({ mode })}
        />
        <SwitchSetting
          title="Tell me on my phone when one waits for me"
          text="Needs notifications to be on under Phone."
          on={s.tellWhenDue}
          onChange={(tellWhenDue) => set({ tellWhenDue })}
        />
      </Group>

      <Plans defaultPlanId={s.defaultPlanId} onDefault={(id) => set({ defaultPlanId: id })} />

      <Group title="Which emails get a plan by themselves">
        <Ways
          label="Which emails get a plan by themselves"
          ways={starts}
          value={s.startFor}
          onChange={(startFor) => set({ startFor })}
        />
        {s.startFor === "all" && (
          <SwitchSetting
            title="Only when the email asks for something"
            text="A thank you or an answer without a question gets no follow-ups."
            on={s.onlyQuestions}
            onChange={(onlyQuestions) => set({ onlyQuestions })}
          />
        )}
        {s.startFor !== "never" && (
          <>
            {boxes.length > 1 && (
              <Setting title="From these mailboxes" below>
                <MailboxesField
                  label="From these mailboxes"
                  value={s.startMailboxes}
                  onChange={(startMailboxes) => set({ startMailboxes })}
                />
              </Setting>
            )}
            <Setting
              title="Never by itself for"
              text="Addresses, or whole domains such as your own company. You can still choose a plan for them. Mail to more than five people is always left out."
              below
            >
              <AddressList
                label="Address or domain to leave out"
                value={s.leaveOut}
                onChange={(leaveOut) => set({ leaveOut })}
              />
            </Setting>
          </>
        )}
      </Group>

      <MoreChoices>
        <Group
          title="When it stops"
          text="An answer or a failed delivery always ends it, even in the last second before one leaves."
        >
          <SwitchSetting
            title="Also when they write in another conversation"
            text="They answered, only not under your email."
            on={s.stopOnOtherMail}
            onChange={(stopOnOtherMail) => set({ stopOnOtherMail })}
          />
          <SwitchSetting
            title="When I mark the conversation done"
            text="Done means you no longer wait for it."
            on={s.stopWhenDone}
            onChange={(stopWhenDone) => set({ stopWhenDone })}
          />
          <SwitchSetting
            title="When they click a link"
            text="For mail where the click is what you wanted. Only known for tracked mail."
            on={s.stopOnClick}
            onChange={(stopOnClick) => set({ stopOnClick })}
          />
          <Setting
            title="When an automatic reply comes back"
            text="Such as an out of office message."
            below
          >
            <Options
              label="When an automatic reply comes back"
              options={
                [
                  ["pause", "Wait longer"],
                  ["answer", "Stop, like an answer"],
                  ["ignore", "Go on as planned"],
                ] as const
              }
              value={s.autoReply}
              onChange={(autoReply) => set({ autoReply })}
            />
            {s.autoReply === "pause" && (
              <div className="mt-4">
                <Stepper
                  label="Days to wait after an automatic reply"
                  value={s.pauseDays}
                  min={1}
                  max={30}
                  unit={["day after it", "days after it"]}
                  onChange={(pauseDays) => set({ pauseDays })}
                />
              </div>
            )}
          </Setting>
        </Group>

        <Group title="When they may leave" text="In your own time zone.">
          <Setting title="Hours" below>
            <div className="flex flex-wrap items-center gap-2.5 text-lg">
              From
              <HourSelect
                label="First hour"
                value={s.fromHour}
                from={0}
                to={23}
                onChange={(fromHour) => set({ fromHour, toHour: Math.max(s.toHour, fromHour + 1) })}
              />
              to
              <HourSelect
                label="Last hour"
                value={s.toHour}
                from={s.fromHour + 1}
                to={24}
                onChange={(toHour) => set({ toHour })}
              />
            </div>
          </Setting>
          <Setting title="Days" below>
            <Several
              label="Days"
              options={weekdays}
              value={s.weekdays}
              atLeastOne
              onChange={(days) => set({ weekdays: days })}
            />
          </Setting>
          <Setting
            title="Most that go out by themselves"
            text="What is over it moves to the next day. Ones you say yes to are not counted."
          >
            <NumberField
              label="Most follow-ups a day"
              value={s.perDay}
              min={1}
              max={500}
              unit="a day"
              onChange={(perDay) => set({ perDay })}
            />
          </Setting>
        </Group>

        <Group title="After the last one">
          <Setting title="Wait for an answer this long">
            <Stepper
              label="Days to wait after the last follow-up"
              value={s.waitAfterLast}
              min={1}
              max={30}
              unit={["day", "days"]}
              onChange={(waitAfterLast) => set({ waitAfterLast })}
            />
          </Setting>
          <Setting title="If there is still none" below>
            <Options
              label="If there is still no answer"
              options={
                [
                  ["leave", "Leave it where it is"],
                  ["done", "Mark it done"],
                  ["tell", "Tell me on my phone"],
                ] as const
              }
              value={s.afterLast}
              onChange={(afterLast) => set({ afterLast })}
            />
          </Setting>
        </Group>
      </MoreChoices>
    </>
  );
}

function Plans({
  defaultPlanId,
  onDefault,
}: {
  defaultPlanId: string | null;
  onDefault: (id: string) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: plans } = useQuery(trpc.followups.plans.queryOptions());
  const [editing, setEditing] = useState<{
    id?: string;
    name: string;
    steps: Plan["steps"];
  } | null>(null);
  const remove = useMutation(
    trpc.followups.deletePlan.mutationOptions({
      onSuccess: () => toast("Plan deleted. What is already going carries on."),
      onError: (error) => toast(error.message),
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.followups.pathKey() }),
    }),
  );
  if (!plans) return null;
  const usual = plans.find((p) => p.id === defaultPlanId) ?? plans[0];
  return (
    <Group
      title="Plans"
      text="How often, when, and with what words. The usual one is offered first and used when a plan starts by itself."
    >
      <ul className="border-t">
        {plans.map((plan) => (
          <li key={plan.id} className="border-b">
            {editing && editing.id === plan.id ? (
              <PlanEditor plan={editing} onDone={() => setEditing(null)} />
            ) : (
              <div className="py-4">
                <h3 className="text-lg font-semibold">
                  {plan.name}
                  {plan.id === usual?.id && (
                    <span className="ml-2.5 text-base font-normal text-soft">Your usual one</span>
                  )}
                </h3>
                <ol className="mt-1.5 grid gap-1">
                  {plan.steps.map((step, i) => (
                    <li
                      // biome-ignore lint/suspicious/noArrayIndexKey: shown in order and never changed here
                      key={i}
                      className="wide:grid wide:grid-cols-[15rem_minmax(0,1fr)] wide:gap-4"
                    >
                      <span className="font-medium">{stepTime(step, i)}</span>
                      <span className="line-clamp-2 text-soft">{stepText(step)}</span>
                    </li>
                  ))}
                </ol>
                {plan.numbers && plan.numbers.started > 0 && (
                  <p className="mt-2 text-soft">
                    Last 90 days: used {plural(plan.numbers.started, "time")},{" "}
                    {plan.numbers.answered} answered
                  </p>
                )}
                <div className="mt-2 -ml-3 flex flex-wrap">
                  <button type="button" className="btn btn-text" onClick={() => setEditing(plan)}>
                    Change
                  </button>
                  <button
                    type="button"
                    className="btn btn-text"
                    onClick={() => setEditing({ name: `${plan.name} 2`, steps: plan.steps })}
                  >
                    Copy
                  </button>
                  {plan.id !== usual?.id && (
                    <button
                      type="button"
                      className="btn btn-text"
                      onClick={() => onDefault(plan.id)}
                    >
                      Make it the usual one
                    </button>
                  )}
                  {plans.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-text"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate({ id: plan.id })}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {editing && !editing.id ? (
        <PlanEditor key={editing.name} plan={editing} onDone={() => setEditing(null)} />
      ) : (
        <button type="button" className="btn btn-line mt-4" onClick={() => setEditing(newPlan())}>
          <Plus size={14} weight="bold" aria-hidden="true" /> New plan
        </button>
      )}
    </Group>
  );
}
