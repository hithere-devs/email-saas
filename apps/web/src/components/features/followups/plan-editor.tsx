import { ArrowDown, ArrowUp, Plus, Trash } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useTRPC } from "@/lib/trpc";
import { Options } from "../../mail/controls";
import { NumberField } from "../fields";
import type { Plan } from "./use-followups";
import { type Step, whenOptions } from "./words";

const MOST_STEPS = 6;
const fresh: Step = { days: 3, when: "unanswered", write: "ai", text: "", subject: "" };
const writes = [
  ["ai", "The AI, by itself"],
  ["guided", "The AI, as I tell it"],
  ["fixed", "My own words"],
] as const;

/** Changes one plan, or makes a new one. Nothing is saved before the button is pressed. */
export function PlanEditor({
  plan,
  onDone,
}: {
  plan: { id?: string; name: string; steps: Step[] };
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [name, setName] = useState(plan.name);
  // Steps have no ID of their own, and they can change places.
  const [steps, setSteps] = useState(() =>
    plan.steps.map((step) => ({ ...step, key: crypto.randomUUID() })),
  );
  const nameId = useId();
  const save = useMutation(
    trpc.followups.savePlan.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: trpc.followups.pathKey() });
        toast(plan.id ? "Plan saved. What is already going keeps the old steps." : "Plan saved");
        onDone();
      },
    }),
  );
  const change = (key: string, patch: Partial<Step>) =>
    setSteps((all) => all.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const move = (index: number, by: 1 | -1) =>
    setSteps((all) => {
      const next = [...all];
      const [step] = next.splice(index, 1);
      if (step) next.splice(index + by, 0, step);
      return next;
    });
  const unwritten = steps.some((s) => s.write !== "ai" && !s.text.trim());
  return (
    <form
      className="py-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ id: plan.id, name, steps: steps.map(({ key: _, ...step }) => step) });
      }}
    >
      <label htmlFor={nameId} className="text-lg font-semibold">
        Name
      </label>
      <input
        id={nameId}
        // biome-ignore lint/a11y/noAutofocus: it opens because someone pressed a button for it
        autoFocus
        maxLength={60}
        className="input mt-1.5 block max-w-[22rem]"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <ol className="mt-5 grid gap-4">
        {steps.map((step, index) => (
          <li key={step.key} className="rounded-lg border p-4">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-lg">
              <span className="font-semibold">{index ? "Then after" : "After"}</span>
              <NumberField
                label={`Step ${index + 1}: days`}
                value={step.days}
                min={1}
                max={60}
                unit={step.days === 1 ? "day" : "days"}
                onChange={(days) => change(step.key, { days })}
              />
              <span className="ml-auto flex max-wide:-mr-2">
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={`Move step ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={15} />
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={`Move step ${index + 1} down`}
                  disabled={index === steps.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={15} />
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={`Remove step ${index + 1}`}
                  disabled={steps.length === 1}
                  onClick={() => setSteps((all) => all.filter((s) => s.key !== step.key))}
                >
                  <Trash size={15} />
                </button>
              </span>
            </div>
            <p className="mt-4 mb-1.5 font-semibold">Only if</p>
            <Options
              label={`Step ${index + 1}: only if`}
              options={whenOptions}
              value={step.when}
              onChange={(when) => change(step.key, { when })}
            />
            <p className="mt-4 mb-1.5 font-semibold">Who writes it</p>
            <Options
              label={`Step ${index + 1}: who writes it`}
              options={writes}
              value={step.write}
              onChange={(write) => change(step.key, { write })}
            />
            {step.write !== "ai" && (
              <>
                <textarea
                  aria-label={step.write === "fixed" ? "The words" : "What the AI should write"}
                  maxLength={4000}
                  placeholder={
                    step.write === "fixed"
                      ? "Hi {first name},\n\nDid you get to my email about {subject}?"
                      : "Offer a short call, and mention the free trial."
                  }
                  className="input mt-3 field-sizing-content min-h-24 resize-none leading-normal"
                  value={step.text}
                  onChange={(event) => change(step.key, { text: event.target.value })}
                />
                <p className="mt-1.5 text-sm text-pretty text-soft">
                  You can use {"{first name}"}, {"{name}"}, {"{subject}"}, {"{date}"} of the first
                  email and {"{my first name}"}.{" "}
                  {step.write === "fixed" && "Your signature is added."}
                </p>
              </>
            )}
            <label className="mt-4 block font-semibold">
              Subject
              <input
                maxLength={200}
                placeholder="Leave empty to stay in the same conversation"
                className="input mt-1.5 block font-normal"
                value={step.subject}
                onChange={(event) => change(step.key, { subject: event.target.value })}
              />
            </label>
          </li>
        ))}
      </ol>
      {steps.length < MOST_STEPS && (
        <button
          type="button"
          className="btn btn-line mt-4"
          onClick={() => setSteps((all) => [...all, { ...fresh, key: crypto.randomUUID() }])}
        >
          <Plus size={14} weight="bold" aria-hidden="true" /> Add a step
        </button>
      )}
      {steps.some((s) => s.when !== "unanswered") && (
        <p className="mt-4 max-w-[62ch] text-pretty text-soft">
          Opens and clicks are only known for tracked mail. Without that, "not opened" counts as no
          answer, and steps for opened or clicked mail are left out.
        </p>
      )}
      {save.isError && (
        <p role="alert" className="mt-4 font-medium text-ember">
          {save.error.message}
        </p>
      )}
      <div className="mt-5 flex gap-1.5">
        <button
          type="submit"
          className="btn btn-go"
          disabled={save.isPending || !name.trim() || unwritten}
        >
          Save the plan
        </button>
        <button type="button" className="btn btn-text" onClick={onDone}>
          Don't save
        </button>
      </div>
    </form>
  );
}

export const newPlan = (): Pick<Plan, "name" | "steps"> => ({ name: "", steps: [fresh] });
