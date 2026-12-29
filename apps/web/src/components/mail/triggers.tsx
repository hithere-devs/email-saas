import { Trash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { plural, recently } from "@/lib/format";
import { type Trigger, useTRPC } from "@/lib/trpc";
import { Switch } from "./controls";
import { useDesk } from "./desk";
import { MailboxSelect } from "./mailbox";

/** Which mail starts it, in one sentence. */
export const triggerWords = ({
  fromAddress,
  words,
  condition,
}: Pick<Trigger, "fromAddress" | "words" | "condition">) =>
  [
    `When ${fromAddress.startsWith("@") ? `someone at ${fromAddress.slice(1)}` : fromAddress || "anyone"} writes`,
    words && `with the words "${words}"`,
    condition && `and ${condition}`,
  ]
    .filter(Boolean)
    .join(" ");

/** Tasks for the agent that start by themselves when a certain email arrives. */
export function Triggers() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { agent } = useDesk();
  const { data = [] } = useQuery(trpc.triggers.queryOptions());
  const [open, setOpen] = useState<string | null>(null);
  const settled = {
    onError: (error: { message: string }) => void toast(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.triggers.pathKey() }),
  };
  const turn = useMutation(trpc.switchTrigger.mutationOptions(settled));
  const remove = useMutation(trpc.removeTrigger.mutationOptions(settled));
  if (!agent && !data.length) return null;
  return (
    <section className="mt-10">
      <h2 className="text-xl font-semibold">Tasks that start on their own</h2>
      <p className="mt-1 mb-4 max-w-[60ch] text-pretty text-soft">
        When a certain email arrives, the agent does something with it. It still asks before
        anything leaves.
      </p>
      {data.length > 0 && (
        <ul className="border-t">
          {data.map((t) => (
            <li key={t.id} className="border-b py-3">
              {open === t.id ? (
                <TriggerForm trigger={t} onDone={() => setOpen(null)} />
              ) : (
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    className="min-w-0 flex-1 rounded-sm text-left"
                    onClick={() => setOpen(t.id)}
                  >
                    <span
                      className={`block text-pretty ${t.enabled ? "font-medium" : "text-soft"}`}
                    >
                      {t.task}
                    </span>
                    <span className="block text-sm text-pretty text-soft">
                      {triggerWords(t)}.{" "}
                      {t.uses
                        ? `Started ${plural(t.uses, "time")}${t.lastAt ? `, last ${recently(t.lastAt)}` : ""}.`
                        : "Not started yet."}
                    </span>
                    {t.problem && (
                      <span className="block text-sm font-medium text-ember">{t.problem}</span>
                    )}
                  </button>
                  <Switch
                    label={t.task}
                    on={t.enabled}
                    onChange={(enabled) => turn.mutate({ id: t.id, enabled })}
                  />
                  <button
                    type="button"
                    className="btn-icon -mr-2"
                    aria-label={`Delete: ${t.task}`}
                    title="Delete it"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ id: t.id })}
                  >
                    <Trash size={16} />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {open === "new" ? (
        <TriggerForm onDone={() => setOpen(null)} />
      ) : (
        <button
          type="button"
          className={`btn btn-line ${data.length ? "mt-4" : ""}`}
          onClick={() => setOpen("new")}
        >
          Add one
        </button>
      )}
    </section>
  );
}

function TriggerForm({ trigger, onDone }: { trigger?: Trigger; onDone: () => void }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { boxes, only } = useDesk();
  const own = boxes.filter((box) => box.right === "own");
  const [mailboxId, setMailbox] = useState<string | null>(
    trigger ? trigger.mailboxId : (only?.id ?? null),
  );
  const save = useMutation(
    trpc.saveTrigger.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: trpc.triggers.pathKey() });
        onDone();
      },
    }),
  );
  const field = "grid gap-1.5 font-semibold";
  return (
    <form
      className="grid gap-4 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const said = (name: string) => String(form.get(name) ?? "").trim();
        save.mutate({
          id: trigger?.id,
          task: said("task"),
          fromAddress: said("from"),
          words: said("words"),
          condition: said("condition"),
          mailboxId,
        });
      }}
    >
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-soft">Which mail? Fill in at least one.</legend>
        <label className={field}>
          From
          <input
            name="from"
            className="input font-normal"
            placeholder="maya@acme.com or @acme.com"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={320}
            defaultValue={trigger?.fromAddress}
          />
        </label>
        <label className={field}>
          With these words
          <input
            name="words"
            className="input font-normal"
            placeholder="invoice"
            maxLength={200}
            defaultValue={trigger?.words}
          />
        </label>
        <label className={`${field} sm:col-span-2`}>
          What kind of mail, in your own words
          <input
            name="condition"
            className="input font-normal"
            placeholder="someone asks for a price"
            maxLength={300}
            defaultValue={trigger?.condition}
          />
        </label>
      </fieldset>
      <label className={field}>
        What the agent does then
        <textarea
          name="task"
          required
          minLength={5}
          maxLength={4000}
          className="input field-sizing-content min-h-20 resize-none leading-normal font-normal"
          placeholder="Write an answer with our price list and save it as a draft."
          defaultValue={trigger?.task}
        />
      </label>
      {own.length > 1 && (
        <div className="flex items-center text-soft">
          For
          <MailboxSelect
            right="own"
            label="Which mailbox it is for"
            none="all mailboxes"
            value={mailboxId}
            onChange={setMailbox}
            className="px-2! text-ink"
          />
        </div>
      )}
      {save.isError && (
        <p role="alert" className="font-medium text-ember">
          {save.error.message}
        </p>
      )}
      <div className="flex gap-1">
        <button type="submit" className="btn btn-go" disabled={save.isPending}>
          {trigger ? "Save" : "Turn it on"}
        </button>
        <button type="button" className="btn btn-text" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
