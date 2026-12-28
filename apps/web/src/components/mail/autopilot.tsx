import { Minus, Plus, Trash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { plural, recently } from "@/lib/format";
import { type RulePreview, type Autopilot as Settings, useTRPC } from "@/lib/trpc";
import { Side, useDesk } from "./desk";
import { RuleMatches } from "./proposal";

export function Autopilot({ onOpenThread }: { onOpenThread: (id: string) => void }) {
  const trpc = useTRPC();
  const { data, isError, refetch } = useQuery(
    trpc.autopilot.queryOptions(undefined, {
      refetchInterval: (query) => (query.state.data?.preparing ? 4000 : 30_000),
    }),
  );
  if (isError)
    return (
      <div className="column grid justify-items-start gap-4 pt-16">
        <h1 className="flare text-3xl">Autopilot did not load</h1>
        <button type="button" className="btn btn-go" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  if (!data)
    return (
      <div className="column grid gap-4 pt-10" role="status" aria-label="Loading autopilot">
        <span className="wait h-8 w-1/3" />
        <span className="wait h-4 w-2/3" />
      </div>
    );
  return <Loaded data={data} onOpenThread={onOpenThread} />;
}

function useChange() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const queryKey = trpc.autopilot.queryKey();
  return useMutation(
    trpc.updateAutopilot.mutationOptions({
      onMutate: async (patch) => {
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData(queryKey, (old) => (old ? { ...old, ...patch } : old));
      },
      onError: () => toast("That change was not saved. Check your connection and try again."),
      onSettled: () => {
        queryClient.invalidateQueries({ queryKey });
        queryClient.invalidateQueries({ queryKey: trpc.today.pathKey() });
      },
    }),
  );
}

function Loaded({ data, onOpenThread }: { data: Settings; onOpenThread: (id: string) => void }) {
  const change = useChange();
  const { enabled, model, preparing, followUpDays } = data;
  const status = !model
    ? "It needs an AI model to read mail."
    : !enabled
      ? "It isn't reading new mail."
      : preparing
        ? `Reading ${plural(preparing, "message")} now.`
        : "Everything that has arrived is read.";
  return (
    <div className="h-full overflow-y-auto">
      <div className="column pt-8 pb-20">
        <div className="flex items-start justify-between gap-6">
          <h1 className="flare text-3xl">
            Autopilot is {enabled && model ? "on" : enabled ? "waiting for a model" : "off"}
          </h1>
          <Switch
            label="Autopilot"
            on={enabled}
            onChange={(on) => change.mutate({ enabled: on })}
          />
        </div>
        <p className="mt-3 max-w-[60ch] text-lg text-pretty text-soft">
          It reads new mail, sorts it, writes the answers and follows up when people go quiet. It
          can file mail under rules you turned on. It never sends or deletes anything by itself.{" "}
          <span className="font-medium text-ink">{status}</span>
        </p>
        {!model && (
          <div className="mt-5 max-w-[60ch] rounded-lg bg-hover px-4 py-3.5">
            <p className="font-semibold">No AI model is connected</p>
            <p className="mt-1 text-soft">
              Still working: sorting by simple rules, rules about a single sender, and everything
              you do by hand. Whoever runs this server can connect a model with the AI settings in
              its .env file.
            </p>
          </div>
        )}

        <Section
          title="Follow up when nobody answers"
          text="Autopilot writes the nudge and puts it in Today. You decide whether to send it."
        >
          <div className="flex items-center gap-3 text-lg">
            After
            <span className="flex items-center rounded-md border border-soft">
              <button
                type="button"
                className="btn-icon"
                aria-label="One day less"
                disabled={followUpDays <= 1}
                onClick={() => change.mutate({ followUpDays: followUpDays - 1 })}
              >
                <Minus size={14} weight="bold" />
              </button>
              <output className="w-8 text-center font-semibold">{followUpDays}</output>
              <button
                type="button"
                className="btn-icon"
                aria-label="One day more"
                disabled={followUpDays >= 30}
                onClick={() => change.mutate({ followUpDays: followUpDays + 1 })}
              >
                <Plus size={14} weight="bold" />
              </button>
            </span>
            {followUpDays === 1 ? "day" : "days"}
          </div>
        </Section>

        <Rules data={data} />

        <Section
          title="How you write"
          text={
            data.styleBy === "person"
              ? "In your own words. Empty it and autopilot goes back to learning from the mail you send."
              : data.styleBy === "model"
                ? "Learned from the mail you've sent. Change it and it stays the way you wrote it."
                : "Autopilot fills this in once it has read enough of the mail you've sent. You can write it yourself instead."
          }
        >
          <Editable
            label="How you write"
            value={data.style}
            placeholder="Short. First names. No exclamation marks. Signs off with Sam."
            emptyLabel="Learn it from my mail"
            onSave={(style) => change.mutateAsync({ style })}
          />
        </Section>

        <Section
          title="Things to remember"
          text="Facts autopilot and the assistant should know when they write for you."
        >
          <Editable
            label="Things to remember"
            value={data.about}
            placeholder="I don't take calls before 11. I'm away 24 to 28 December."
            onSave={(about) => change.mutateAsync({ about })}
          />
        </Section>
        <div className="-mx-4 mt-10 border-t wide:hidden">
          <Activity data={data} onOpenThread={onOpenThread} />
        </div>
      </div>
      <Side>
        <div className="flex min-h-0 flex-1 flex-col max-wide:hidden">
          <Activity data={data} onOpenThread={onOpenThread} />
        </div>
      </Side>
    </div>
  );
}

function Section({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-10 border-t pt-5">
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="mt-1 mb-4 max-w-[60ch] text-pretty text-soft">{text}</p>
      {children}
    </section>
  );
}

function Switch({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-10 shrink-0 rounded-md transition-colors duration-150 before:absolute before:-inset-2 before:content-[''] ${on ? "bg-go" : "bg-soft"}`}
    >
      <span
        className={`absolute top-1 left-1 size-4 rounded-sm bg-page transition-transform duration-150 ${on ? "translate-x-4" : ""}`}
      />
    </button>
  );
}

function Editable({
  label,
  value,
  placeholder,
  emptyLabel,
  onSave,
}: {
  label: string;
  value: string;
  placeholder: string;
  /** What saving an emptied box does, when that is something special. */
  emptyLabel?: string;
  onSave: (text: string) => Promise<unknown>;
}) {
  const [text, setText] = useState(value);
  const saved = useRef(value);
  // Something learned in the background shows up, unless there are unsaved words here.
  useEffect(() => {
    setText((current) => (current === saved.current ? value : current));
    saved.current = value;
  }, [value]);
  const save = useMutation({ mutationFn: onSave });
  const dirty = text !== value;
  return (
    <div>
      <textarea
        aria-label={label}
        className="input field-sizing-content min-h-24 resize-none leading-normal"
        maxLength={2000}
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {dirty && (
        <div className="mt-2 flex gap-1">
          <button
            type="button"
            className="btn btn-go"
            disabled={save.isPending}
            onClick={() => save.mutate(text.trim(), { onSuccess: () => setText(text.trim()) })}
          >
            {!text.trim() && emptyLabel ? emptyLabel : "Save"}
          </button>
          <button type="button" className="btn btn-text" onClick={() => setText(value)}>
            Put it back
          </button>
        </div>
      )}
    </div>
  );
}

function Rules({ data }: { data: Settings }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [found, setFound] = useState<RulePreview | null>(null);
  const refresh = () => {
    for (const key of [
      trpc.autopilot.pathKey(),
      trpc.today.pathKey(),
      trpc.threads.pathKey(),
      trpc.counts.pathKey(),
    ])
      queryClient.invalidateQueries({ queryKey: key });
  };
  const preview = useMutation(trpc.previewRule.mutationOptions({ onSuccess: setFound }));
  const save = useMutation(
    trpc.saveRule.mutationOptions({
      onSuccess: () => {
        toast("Rule saved");
        setText("");
        setFound(null);
        refresh();
      },
    }),
  );
  const update = useMutation(trpc.updateRule.mutationOptions({ onSettled: refresh }));
  const remove = useMutation(trpc.deleteRule.mutationOptions({ onSettled: refresh }));
  const problem = preview.error ?? save.error;

  return (
    <Section
      title="Rules"
      text={
        data.model
          ? "Say in plain words what should happen to some mail. You see what a rule matches before you save it."
          : "New rules in your own words need an AI model. Without one, you can still stop a sender while you skim in Today."
      }
    >
      {data.model && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setFound(null);
            save.reset();
            if (text.trim().length > 2) preview.mutate({ text });
          }}
        >
          <span className="flex items-center gap-2 rounded-md border border-soft pr-1 pl-3 focus-within:outline-2 focus-within:outline-ink">
            <input
              aria-label="A new rule in your own words"
              className="h-10 min-w-0 flex-1 bg-transparent text-lg outline-none"
              placeholder="Mark build notices done unless something failed"
              maxLength={300}
              value={text}
              disabled={preview.isPending}
              onChange={(event) => {
                setText(event.target.value);
                setFound(null);
              }}
            />
            <button
              type="submit"
              className="btn btn-line"
              disabled={preview.isPending || text.trim().length < 3}
            >
              {preview.isPending ? "Checking your mail" : "See what it matches"}
            </button>
          </span>
          {problem && (
            <p role="alert" className="mt-2 font-medium text-ember">
              {problem.message}
            </p>
          )}
          {found && (
            <div className="arrive mt-1 rounded-lg px-3 pb-2">
              <RuleMatches preview={found} />
              <div className="mt-3 flex flex-wrap gap-1">
                <button
                  type="button"
                  className="btn btn-go"
                  disabled={save.isPending}
                  onClick={() =>
                    save.mutate({
                      text: found.rule.text,
                      fromAddress: found.rule.fromAddress,
                      action: found.rule.action,
                      applyTo: found.matches.map((match) => match.id),
                    })
                  }
                >
                  {found.matches.length
                    ? `Save rule and apply it to ${found.matches.length} now`
                    : "Save rule"}
                </button>
                {found.matches.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-text"
                    disabled={save.isPending}
                    onClick={() =>
                      save.mutate({
                        text: found.rule.text,
                        fromAddress: found.rule.fromAddress,
                        action: found.rule.action,
                        applyTo: [],
                      })
                    }
                  >
                    Only new mail
                  </button>
                )}
              </div>
            </div>
          )}
        </form>
      )}
      {data.rules.length > 0 ? (
        <ul className={data.model ? "mt-5 border-t" : "border-t"}>
          {data.rules.map((rule) => (
            <li key={rule.id} className="flex items-center gap-4 border-b py-3">
              <span className="min-w-0 flex-1">
                <span className={`block text-pretty ${rule.enabled ? "font-medium" : "text-soft"}`}>
                  {rule.text}
                </span>
                <span className="text-sm text-soft">
                  {rule.actionLabel}
                  {rule.fromAddress && `, from ${rule.fromAddress}`}.{" "}
                  {rule.uses
                    ? `Used ${rule.uses === 1 ? "once" : `${rule.uses} times`}.`
                    : "Not used yet."}
                </span>
              </span>
              <Switch
                label={`Rule: ${rule.text}`}
                on={rule.enabled}
                onChange={(enabled) => update.mutate({ id: rule.id, enabled })}
              />
              <button
                type="button"
                className="btn-icon -mr-2"
                aria-label={`Delete the rule: ${rule.text}`}
                title="Delete this rule. Mail it already filed stays where it is."
                disabled={remove.isPending}
                onClick={() => remove.mutate({ id: rule.id })}
              >
                <Trash size={16} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        !data.model && <p className="text-soft">You have no rules.</p>
      )}
    </Section>
  );
}

/** What autopilot did while nobody was looking, newest first. */
function Activity({ data, onOpenThread }: { data: Settings; onOpenThread: (id: string) => void }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { box, receiveSample } = useDesk();
  const undo = useMutation(
    trpc.undoActivity.mutationOptions({
      onError: (error) => toast(error.message),
      onSettled: () => {
        for (const key of [
          trpc.autopilot.pathKey(),
          trpc.today.pathKey(),
          trpc.threads.pathKey(),
          trpc.thread.pathKey(),
          trpc.counts.pathKey(),
        ])
          queryClient.invalidateQueries({ queryKey: key });
      },
    }),
  );
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto pt-4 pb-6 wide:px-6">
        <h2 className="px-4 text-xl font-semibold">What it did</h2>
        {data.activity.length ? (
          <ul className="mt-2">
            {data.activity.map((entry) => (
              <li
                key={entry.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 rounded-lg px-4 py-2.5 hover:bg-hover"
              >
                <button
                  type="button"
                  className="min-w-0 rounded-sm text-left"
                  onClick={() => onOpenThread(entry.threadId)}
                >
                  <span className="block truncate font-semibold">{entry.subject}</span>
                  <span className={`block text-pretty ${entry.undone ? "line-through" : ""}`}>
                    {entry.text}
                  </span>
                  <span className="text-sm text-soft">{recently(entry.createdAt)}</span>
                </button>
                {entry.undone ? (
                  <span className="pt-0.5 text-sm text-soft">Undone</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-text -mt-1 -mr-2 px-2 text-ink"
                    disabled={undo.isPending && undo.variables?.id === entry.id}
                    onClick={() => undo.mutate({ id: entry.id })}
                  >
                    Undo
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 px-4 text-pretty text-soft">
            Nothing yet. When a rule files something, it's listed here and you can undo it.
          </p>
        )}
      </div>
      {box.provider === "sample" && (
        <div className="px-4 pt-1 pb-4 wide:px-10">
          <button type="button" className="btn btn-line" onClick={receiveSample}>
            Receive a sample email
          </button>
        </div>
      )}
    </>
  );
}
