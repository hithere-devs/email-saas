import { Trash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { plural, recently } from "@/lib/format";
import { go } from "@/lib/routes";
import { type Autopilot as Data, type RulePreview, useTRPC } from "@/lib/trpc";
import { Switch } from "./controls";
import { Side, useDesk } from "./desk";
import { MailboxSelect, MailboxTag, Tag } from "./mailbox";
import { RuleMatches } from "./rule-matches";
import { Triggers } from "./triggers";

export function Autopilot({ onOpenThread }: { onOpenThread: (id: string) => void }) {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const { data, isError, refetch } = useQuery(
    trpc.autopilot.queryOptions(scope, {
      refetchInterval: (query) => (query.state.data?.preparing ? 4000 : 30_000),
    }),
  );
  if (isError && !data)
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

function Loaded({ data, onOpenThread }: { data: Data; onOpenThread: (id: string) => void }) {
  const { boxes, only } = useDesk();
  const { model, preparing } = data;
  const shown = only ? [only] : boxes;
  const on = shown.filter((box) => box.autopilotOn);
  const state = !on.length
    ? "off"
    : !model
      ? "waiting for a model"
      : on.length < shown.length
        ? `on for ${on.length} of ${shown.length} mailboxes`
        : "on";
  return (
    <div className="h-full overflow-y-auto">
      <div className="column pt-8 pb-20">
        <h1 className="flare text-3xl">
          Autopilot is {state}
          {only && boxes.length > 1 && ` for ${only.label}`}
        </h1>
        <p className="mt-3 max-w-[60ch] text-lg text-pretty text-soft">
          It reads new mail, sorts it, writes the answers and follows up when people go quiet. It
          can file mail under rules you turned on. It never sends or deletes anything by itself.{" "}
          {on.length > 0 && (
            <span className="font-medium text-ink">
              {!model
                ? "It needs an AI model to read mail."
                : preparing
                  ? `Reading ${plural(preparing, "message")} now.`
                  : "Everything that has arrived is read."}
            </span>
          )}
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
        <ul className="mt-6 border-t">
          {shown.map((box) => (
            <li key={box.id} className="border-b">
              <button
                type="button"
                className="-mx-3 flex w-[calc(100%+1.5rem)] flex-wrap items-center gap-x-3 rounded-md px-3 py-2.5 text-left hover:bg-hover"
                onClick={() => go("settings", box.id)}
              >
                {boxes.length > 1 && <Tag box={box} />}
                <span>
                  {box.autopilotOn
                    ? `On. Follows up after ${plural(box.followUpDays, "day")}.`
                    : "Off. It isn't reading new mail."}
                </span>
                <span className="link ml-auto">Change, or say how you write</span>
              </button>
            </li>
          ))}
        </ul>

        <Rules data={data} />
        <Triggers />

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
    <section className="mt-10">
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="mt-1 mb-4 max-w-[60ch] text-pretty text-soft">{text}</p>
      {children}
    </section>
  );
}

function Rules({ data }: { data: Data }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { boxes, only, scope } = useDesk();
  // A new rule is for the mailbox in view, unless another choice is made here.
  const [forBox, setForBox] = useState<string | null>(only?.id ?? null);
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
            if (text.trim().length > 2)
              preview.mutate({ text, ...(forBox ? { mailboxId: forBox } : scope) });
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
          {boxes.length > 1 && (
            <div className="mt-1.5 flex items-center text-soft">
              For
              <MailboxSelect
                right="manage"
                label="Which mailbox the rule is for"
                none="all mailboxes"
                value={forBox}
                onChange={(id) => {
                  setForBox(id);
                  setFound(null);
                }}
                className="px-2! text-ink"
              />
            </div>
          )}
          {problem && (
            <p role="alert" className="mt-2 font-medium text-ember">
              {problem.message}
            </p>
          )}
          {found && (
            <div className="arrive mt-4 rounded-lg px-3 pb-2">
              <RuleMatches {...found} />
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
                      mailboxId: forBox,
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
                        mailboxId: forBox,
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
                  {boxes.length > 1 &&
                    (rule.mailboxId ? (
                      <RuleTag id={rule.mailboxId} />
                    ) : (
                      <span className="mr-2 font-medium text-ink">All mailboxes</span>
                    ))}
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
function Activity({ data, onOpenThread }: { data: Data; onOpenThread: (id: string) => void }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { boxes, only, receiveSample } = useDesk();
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
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate font-semibold">{entry.subject}</span>
                    <MailboxTag id={entry.mailboxId} className="shrink-0" />
                  </span>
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
      {(only ? [only] : boxes).some((box) => box.provider === "sample") && (
        <div className="px-4 pt-1 pb-4 wide:px-10">
          <button type="button" className="btn btn-line" onClick={receiveSample}>
            Receive a sample email
          </button>
        </div>
      )}
    </>
  );
}

function RuleTag({ id }: { id: string }) {
  const { boxes } = useDesk();
  const box = boxes.find((b) => b.id === id);
  return box ? <Tag box={box} className="mr-2" /> : null;
}
