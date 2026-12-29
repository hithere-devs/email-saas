import { useEffect, useRef, useState } from "react";
import { repeats } from "@/lib/agent";
import { planTime } from "@/lib/format";
import type { Repeat } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { usePreferences } from "@/lib/use-preferences";
import { useTaskActions } from "@/lib/use-tasks";
import { noteSpoken } from "@/lib/voice";
import { AttachButton, FileDrop, FileList, useAttachments } from "./attachments";
import { Options } from "./controls";
import { useDesk } from "./desk";
import { MailboxSelect } from "./mailbox";
import { Mic } from "./mic";
import { LaterMenu } from "./send-button";

const again: readonly (readonly [Repeat | "once", string])[] = [
  ["once", "Once"],
  ["day", "Every day"],
  ["weekday", "Every weekday"],
  ["week", "Every week"],
  ["month", "Every month"],
];

const examples = [
  "Who still owes me an answer from last week? Write a short nudge to each.",
  "Write to everyone in the file I add, each with one line about their own company.",
  "Every weekday at 8, tell me what needs me today and what can wait.",
];

/** Room to say more than one line: a longer request, files, another time, again and again. */
export function TellForm({
  text: given = "",
  drop,
  focus,
  onStarted,
}: {
  text?: string;
  drop?: File[];
  /** Someone asked for this form. On the page of all tasks it is only there. */
  focus?: boolean;
  onStarted?: () => void;
}) {
  const { boxes, only, agent } = useDesk();
  const { agentAsks } = usePreferences();
  const { start } = useTaskActions();
  const [text, setText] = useState(given);
  const [mailboxId, setMailbox] = useState<string | null>(only?.id ?? null);
  const [startAt, setStart] = useState<Date | null>(null);
  const [repeat, setRepeat] = useState<Repeat | "once">("once");
  const [picking, setPicking] = useState(false);
  const attachments = useAttachments([]);
  const field = useRef<HTMLTextAreaElement>(null);
  const voice = useFeature("voice").feature?.settings;
  const spoken = useRef(false);
  const add = useRef(attachments.add);
  add.current = attachments.add;
  useEffect(() => {
    if (focus) {
      const end = field.current?.value.length ?? 0;
      field.current?.focus();
      field.current?.setSelectionRange(end, end);
    }
    if (!drop?.length) return;
    const timer = setTimeout(() => add.current(drop));
    return () => clearTimeout(timer);
  }, [drop, focus]);

  if (!agent)
    return (
      <p className="text-pretty">
        The agent needs an AI model that can use tools. Whoever runs this server can connect one
        with the AI settings in its .env file.
      </p>
    );
  const ready = text.trim().length > 0 && !attachments.busy && !start.isPending;
  const submit = (said = text) => {
    if (!said.trim() || attachments.busy || start.isPending) return;
    start.mutate(
      {
        text: said.trim(),
        fileIds: attachments.files.map((file) => file.id),
        ...(mailboxId && { mailboxId }),
        ...(startAt && { startAt, ...(repeat !== "once" && { repeat }) }),
      },
      {
        onSuccess: ({ id }) => {
          if (spoken.current) noteSpoken(id);
          onStarted?.();
        },
      },
    );
  };
  return (
    <form
      className="grid grid-cols-[minmax(0,1fr)] gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FileDrop add={attachments.add} className="rounded-lg">
        <div className="rounded-lg border border-soft pt-2.5 pr-1.5 pb-1.5 pl-4 focus-within:outline-2 focus-within:outline-ink">
          <textarea
            ref={field}
            aria-label="What should it do?"
            maxLength={20_000}
            className="field-sizing-content max-h-[40vh] min-h-24 max-wide:in-data-typing:max-h-32 w-full resize-none bg-transparent pr-2 text-lg leading-normal outline-none"
            placeholder="Say what you want to have at the end, in your own words"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                submit();
              } else if (event.key === "Escape") {
                event.stopPropagation();
                event.currentTarget.blur();
              }
            }}
          />
          <div className="flex items-end justify-end gap-2">
            <div className="min-w-0 flex-1 pb-1 [&>div]:mt-1">
              <FileList attachments={attachments} />
            </div>
            <Mic
              value={text}
              onChange={setText}
              onDone={(said) => {
                spoken.current = true;
                if (voice?.startAtOnce) submit(said);
              }}
            />
            <AttachButton add={attachments.add} />
          </div>
        </div>
      </FileDrop>

      <div className="grid gap-2.5 px-4">
        {boxes.length > 1 && (
          <div className="flex items-center gap-1">
            <span className="w-16 shrink-0 text-soft">Looks in</span>
            <MailboxSelect
              right="read"
              label="Which mailbox it works in"
              none="All mailboxes"
              value={mailboxId}
              onChange={setMailbox}
              className="-ml-1"
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1">
          <span className="w-16 shrink-0 text-soft">Starts</span>
          <LaterMenu
            title="Start it"
            open={picking}
            onOpenChange={setPicking}
            current={startAt}
            onPick={setStart}
          >
            <button type="button" className="btn btn-text -ml-1 px-3 font-semibold text-ink">
              {startAt ? planTime(startAt) : "Right away"}
            </button>
          </LaterMenu>
          {startAt && (
            <button type="button" className="btn btn-text px-2" onClick={() => setStart(null)}>
              Right away instead
            </button>
          )}
        </div>
        {startAt && (
          <Options label="How often" options={again} value={repeat} onChange={setRepeat} />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button type="submit" className="btn btn-go px-4" disabled={!ready}>
          {attachments.busy ? "Adding files" : startAt ? "Plan it" : "Start"}
          {ready && (
            <span aria-hidden="true" className="key max-wide:hidden">
              ⌘ Enter
            </span>
          )}
        </button>
        <span className="text-sm text-soft">
          {startAt && repeat !== "once"
            ? `Runs ${repeats[repeat]} from then on`
            : agentAsks === "never"
              ? "It sends by itself, because you chose that in Settings"
              : "It asks before anything leaves"}
        </span>
      </div>

      {!text.trim() && (
        <div className="px-4 pt-2">
          <p className="text-soft">For example</p>
          <ul className="mt-1 -ml-3 grid">
            {examples.map((example) => (
              <li key={example}>
                <button
                  type="button"
                  className="w-full rounded-md px-3 py-1.5 text-left font-medium text-pretty hover:bg-hover"
                  onClick={() => {
                    setText(example);
                    field.current?.focus();
                  }}
                >
                  {example}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}

export function Tell({ text, drop }: { text?: string; drop?: File[] }) {
  const { close } = useDesk();
  return (
    <section
      aria-label="New task"
      className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-6 wide:px-6 wide:pt-3"
    >
      <div className="mb-3 flex items-center justify-between pl-4">
        <h2 className="flare text-2xl">New task</h2>
        <button type="button" className="btn btn-text px-2" onClick={close}>
          Close{" "}
          <span aria-hidden="true" className="key max-wide:hidden">
            Esc
          </span>
        </button>
      </div>
      {/* The task opens in this place, so the form must not stay on top of it. */}
      <TellForm text={text} drop={drop} focus onStarted={close} />
    </section>
  );
}
