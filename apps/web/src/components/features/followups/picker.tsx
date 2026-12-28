import { Menu } from "@base-ui/react/menu";
import { ArrowBendUpRight, CaretDown, Check } from "@phosphor-icons/react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useIsOn } from "@/lib/use-features";
import type { Draft } from "../../mail/composer";
import { usePlans } from "./use-followups";
import { type Mode, planLine } from "./words";

export type FollowUpChoice = { planId: string | null; mode?: Mode };

const modes = [
  ["ask", "Ask me each time"],
  ["draft", "Put each one in Drafts"],
  ["send", "Send each one by itself"],
] as const;

type Letter = Pick<Draft, "mailboxId" | "threadId" | "to" | "html"> & { id?: string };

/** What the server says will happen after an email that is still being written. */
function useExpected(letter: Letter) {
  const trpc = useTRPC();
  const on = useIsOn("followups");
  const { id, mailboxId, threadId, html } = letter;
  const input = { id, mailboxId, threadId, html, to: letter.to.map((p) => p.address) };
  const asked = JSON.stringify(input);
  // Asked again when the typing rests, not for every letter.
  const [settled, setSettled] = useState(asked);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(asked), 700);
    return () => clearTimeout(timer);
  }, [asked]);
  return useQuery(
    trpc.followups.expected.queryOptions(JSON.parse(settled) as typeof input, {
      enabled: on && letter.to.length > 0,
      placeholderData: keepPreviousData,
    }),
  ).data;
}

/** "If nobody answers", with a plan to pick. Shows nothing while the feature is off. */
function Picker({
  planId,
  mode,
  firstAt,
  onChange,
}: {
  planId: string | null;
  mode: Mode;
  firstAt: Date | null;
  onChange: (choice: FollowUpChoice) => void;
}) {
  const plans = usePlans();
  if (!plans) return null;
  const plan = plans.find((p) => p.id === planId);
  return (
    <div className="min-w-0 pb-1.5">
      <Menu.Root>
        <Menu.Trigger className="btn btn-text h-8! max-w-full px-1.5! pointer-coarse:h-11!">
          <ArrowBendUpRight size={16} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            If nobody answers:{" "}
            <span className="font-semibold text-ink">{plan?.name ?? "nothing"}</span>
          </span>
          <CaretDown size={11} weight="bold" className="shrink-0" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="start" collisionPadding={12} className="z-50">
            <Menu.Popup className="popup max-w-[min(22rem,92vw)]">
              <Menu.RadioGroup value={planId ?? ""}>
                {[{ id: "", name: "Do nothing" }, ...plans].map((p) => (
                  <Menu.RadioItem
                    key={p.id}
                    value={p.id}
                    className="popup-item"
                    closeOnClick
                    onClick={() => onChange({ planId: p.id || null, mode })}
                  >
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <Menu.RadioItemIndicator>
                      <Check size={14} weight="bold" />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
              {plan && (
                <>
                  <Menu.Separator className="my-1 border-t" />
                  <Menu.RadioGroup value={mode}>
                    {modes.map(([value, name]) => (
                      <Menu.RadioItem
                        key={value}
                        value={value}
                        className="popup-item"
                        closeOnClick
                        onClick={() => onChange({ planId, mode: value })}
                      >
                        <span className="min-w-0 flex-1">{name}</span>
                        <Menu.RadioItemIndicator>
                          <Check size={14} weight="bold" />
                        </Menu.RadioItemIndicator>
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioGroup>
                </>
              )}
              <Menu.Separator className="my-1 border-t" />
              <Menu.Item className="popup-item" onClick={() => go("settings", "followups")}>
                Change the plans
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {plan && (
        <p className="px-1.5 text-sm text-pretty text-soft">
          {planLine(plan.steps, mode, firstAt)}
        </p>
      )}
    </div>
  );
}

/** For a quick answer, where the choice goes along with the answer. */
export function AnswerFollowUp({
  letter,
  choice,
  onChange,
}: {
  letter: Letter;
  choice: FollowUpChoice | null;
  onChange: (choice: FollowUpChoice) => void;
}) {
  const expected = useExpected(letter);
  if (!expected) return null;
  return (
    <Picker
      planId={choice ? choice.planId : expected.planId}
      mode={choice?.mode ?? expected.mode}
      firstAt={choice && choice.planId !== expected.planId ? null : expected.firstAt}
      onChange={onChange}
    />
  );
}

/** For a draft. The choice is kept with it, so it is still there tomorrow. */
export function DraftFollowUp({ draft, save }: { draft: Draft; save: () => Promise<unknown> }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const expected = useExpected(draft);
  const [chosen, setChosen] = useState<FollowUpChoice | null>(null);
  const choose = useMutation(
    trpc.followups.choose.mutationOptions({
      onError: () => {
        setChosen(null);
        toast("That choice was not saved. Try again.");
      },
      onSettled: () =>
        queryClient.invalidateQueries({ queryKey: trpc.followups.expected.pathKey() }),
    }),
  );
  if (!expected) return null;
  const mode = chosen?.mode ?? expected.mode;
  return (
    <Picker
      planId={chosen ? chosen.planId : expected.planId}
      mode={mode}
      firstAt={chosen && chosen.planId !== expected.planId ? null : expected.firstAt}
      onChange={(next) => {
        setChosen(next);
        // The draft has to exist before something can be kept with it.
        save().then(
          () => choose.mutate({ outgoingId: draft.id, ...next }),
          () => setChosen(null),
        );
      }}
    />
  );
}
