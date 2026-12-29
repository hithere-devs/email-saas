import { ArrowLeft, Eye, EyeSlash } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { differenceInCalendarDays } from "date-fns";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { textToHtml } from "@/lib/clean-html";
import { coming, personName } from "@/lib/format";
import { findGap } from "@/lib/gaps";
import { useBackCloses } from "@/lib/phone";
import { readStream } from "@/lib/read-stream";
import { go } from "@/lib/routes";
import { withSignature } from "@/lib/signature";
import { may, useClash, usePresence } from "@/lib/team";
import { type Choice, type Person, type ThreadRow, useTRPC } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { usePreferences } from "@/lib/use-preferences";
import { useOfferCheck } from "../features/calendar/hooks";
import { OfferTimes } from "../features/calendar/offer";
import { FollowUpLine, useHasPlan } from "../features/followups/line";
import { AnswerFollowUp, type FollowUpChoice } from "../features/followups/picker";
import { ClashNote } from "../features/team/clash";
import { AnswerText, type AnswerTextHandle } from "./answer-text";
import { AttachButton, FileDrop, FileList, useAttachments } from "./attachments";
import { Composer, type Draft } from "./composer";
import { useDesk } from "./desk";
import { Mic } from "./mic";
import { SavedTextMenu } from "./saved-texts";
import { SendButton } from "./send-button";

type Props = {
  thread: Pick<ThreadRow, "id" | "mailboxId" | "subject" | "lastMessageAt" | "lane" | "status">;
  choices: Choice[];
  to: Person[];
  cc: Person[];
  /** A reply that was started earlier and not sent. */
  unfinished?: Draft | null;
  /** Shown while ready answers are on their way. */
  loading?: boolean;
  /** Number keys pick an answer. Off in lists, where they change lanes. */
  numbers?: boolean;
  onAnswered: () => void;
};

const OWN = "own";
const preview = (text: string) =>
  text
    .replace(/^(hi|hello|dear|hey)\b[^\n]*\n+/i, "")
    .replace(/\s+/g, " ")
    .trim();

/** Your side of a conversation, or why there is nothing to do on it. */
export function Answer(props: Props) {
  const box = useDesk().boxOf(props.thread.mailboxId);
  if (may(box, "answer")) return <Answers {...props} />;
  return (
    <div className="px-8 pt-5 pb-3 wide:flex-1 wide:px-10">
      <p className="text-pretty">
        <span className="font-semibold">You can read this mailbox, not answer from it.</span>{" "}
        {box.ownerName ? `${box.ownerName} shares it with you.` : ""}
      </p>
    </div>
  );
}

/** Pick a ready answer, say it in your own words, or write it. */
function Answers({ thread, choices, to, cc, unfinished, loading, numbers, onAnswered }: Props) {
  const { ai, canTrack, view, resumed, clearResumed, answer, boxOf, leaving } = useDesk();
  const planned = leaving.get(thread.id);
  const { signature, autopilotOn, followUpDays, shared, name } = boxOf(thread.mailboxId);
  const { check, ...clash } = useClash(thread.id, shared);
  const { trackByDefault } = usePreferences();
  const active = view.kind === "context";
  const [picked, setPicked] = useState<string | null>(null);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [trackChoice, setTrack] = useState<boolean | null>(null);
  const track = trackChoice ?? trackByDefault;
  const [followUp, setFollowUp] = useState<FollowUpChoice | null>(null);
  const [later, setLater] = useState(false);
  const attachments = useAttachments([]);
  const { files, busy: uploading } = attachments;
  const [composing, setComposing] = useState<Draft | null>(null);
  const [instruction, setInstruction] = useState("");
  // On a phone the mail has the screen, and your side is a few buttons until one is pressed.
  const [talking, setTalking] = useState(false);
  const editor = useRef<AnswerTextHandle>(null);
  const send = useRef<HTMLButtonElement>(null);
  const words = useRef<HTMLInputElement>(null);
  /** What the AI wrote for each answer, to learn from what is changed before it leaves. */
  const written = useRef<Record<string, string>>({});
  const offers = useOfferCheck({ threadId: thread.id });
  const [taken, setTaken] = useState<string | null>(null);
  const checking = useRef(false);

  const waiting = thread.lane === "waiting" && thread.status === "inbox";
  const trpc = useTRPC();
  const { data: autopilot } = useQuery(trpc.autopilot.queryOptions());
  const working = autopilotOn && autopilot?.model ? autopilot : null;
  // New mail is on screen before autopilot has read it. Its answers come in here when they are ready.
  const { data: unread } = useQuery(
    trpc.thread.queryOptions(
      { id: thread.id },
      {
        enabled: Boolean(working) && !choices.length,
        refetchInterval: (query) => (query.state.data?.preparedAt === null ? 3000 : false),
      },
    ),
  );
  const reading = Boolean(working?.preparing) && unread?.preparedAt === null && !choices.length;
  const days = working ? followUpDays : null;
  const followed = useHasPlan(thread.id);
  const say = useOwnWords(thread.id);
  const options = [
    ...(texts[OWN] === undefined ? [] : [{ id: OWN, label: "In your words", text: "" }]),
    ...choices.map((choice, index) => ({ id: String(index), ...choice })),
  ];
  const current = picked === null ? "" : (texts[picked] ?? "");
  const gap = findGap(current);

  usePresence(thread.id, "answering", shared && (picked !== null || composing !== null));

  // The text is copied when it is picked, so a refresh never changes words under the reader.
  const pick = (id: string) => {
    const option = options.find((o) => o.id === id);
    if (!option) return;
    setTexts((all) => ({ ...all, [id]: all[id] ?? option.text }));
    setPicked(id);
  };
  // A picked answer is one Enter from sent, unless it has a gap to fill in first.
  useEffect(() => {
    if (picked === null || say.isPending) return;
    if (!editor.current?.fillGap()) send.current?.focus();
  }, [picked, say.isPending]);

  // A message that was taken back opens where it was.
  useEffect(() => {
    if (resumed?.threadId !== thread.id) return;
    if (resumed.draft) setComposing(resumed.draft);
    else if (resumed.text !== undefined) {
      setTexts((all) => ({ ...all, [OWN]: resumed.text ?? "" }));
      setPicked(OWN);
    }
    clearResumed();
  }, [resumed, thread.id, clearResumed]);

  const compose = (text: string) =>
    setComposing({
      id: crypto.randomUUID(),
      mailboxId: thread.mailboxId,
      threadId: thread.id,
      to,
      cc,
      bcc: [],
      subject: /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`,
      html: withSignature(text ? textToHtml(text) : "", signature),
      track,
      files,
      written:
        picked === null
          ? undefined
          : (written.current[picked] ?? options.find((o) => o.id === picked)?.text),
    });
  const trySend = (sendAt?: Date) => {
    if (picked === null || say.isPending || uploading || !current.trim()) return;
    if (editor.current?.fillGap()) return;
    const leave = () =>
      check(() => {
        answer({
          thread,
          to,
          text: current,
          track,
          files,
          sendAt,
          nudge: waiting,
          followUp,
          written: written.current[picked],
        });
        onAnswered();
      });
    if (!offers.on) return leave();
    // Times that were offered may have been taken since they were written.
    if (checking.current) return;
    checking.current = true;
    offers
      .check(current)
      .then((problem) => (problem ? setTaken(problem) : leave()))
      .finally(() => {
        checking.current = false;
      });
  };
  const sayIt = () => {
    const wanted = instruction.trim();
    if (!wanted || say.isPending) return;
    const target = picked ?? OWN;
    const before = texts[target];
    // A new answer starts empty. A changed one keeps its old words until new ones arrive.
    if (before === undefined) setTexts((all) => ({ ...all, [target]: "" }));
    say.mutate(
      {
        instruction: wanted,
        current: picked === null ? undefined : before,
        onText: (text) => {
          written.current[target] = text;
          setTexts((all) => ({ ...all, [target]: text }));
        },
      },
      {
        onSuccess: () => setInstruction(""),
        // A failed rewrite keeps the words that were there.
        onError: () => {
          setTexts(({ [target]: _, ...rest }) =>
            before === undefined ? rest : { ...rest, [target]: before },
          );
          if (before === undefined) setPicked(null);
        },
      },
    );
    setPicked(target);
  };

  useKeys(
    active
      ? {
          ...(numbers &&
            !composing &&
            Object.fromEntries(choices.map((_, i) => [String(i + 1), () => pick(String(i))]))),
          r: !composing && (() => (unfinished ? setComposing(unfinished) : compose(current))),
          w: !composing && ai !== null && (() => words.current?.focus()),
          l: !composing && picked !== null && !gap && (() => setLater(true)),
          Enter: !composing && picked !== null && (() => trySend()),
          Escape: composing ? () => setComposing(null) : picked !== null && (() => setPicked(null)),
        }
      : {},
    2,
  );

  const opened = picked !== null || talking || Boolean(composing);
  /** A phone only brings up its keyboard while it still handles the tap, so the field has to be there. */
  const talk = () => {
    flushSync(() => setTalking(true));
    words.current?.focus();
  };
  const shut = useCallback(() => {
    setComposing(null);
    setTalking(false);
    setPicked(null);
  }, []);
  useBackCloses(opened && active, shut);

  if (composing)
    return (
      <div data-answering="" className="flex min-h-0 flex-1 flex-col gap-1 px-4 pb-4 wide:px-6">
        <button
          type="button"
          className="btn btn-text -ml-2 self-start px-2"
          onClick={() => setComposing(null)}
        >
          <ArrowLeft size={15} aria-hidden="true" />
          {choices.length ? "Ready answers" : "Close, keep the draft"}
        </button>
        <Composer
          key={composing.id}
          draft={composing}
          onClose={() => setComposing(null)}
          onSent={() => onAnswered()}
        />
      </div>
    );

  return (
    <>
      {!opened && (
        <div className="pt-2.5 wide:hidden">
          {(planned?.sendAt || reading) && (
            <p className="px-5 pb-1.5 text-soft">
              {planned?.sendAt
                ? `Your reply leaves ${coming(planned.sendAt)}.`
                : "Autopilot is reading this."}
            </p>
          )}
          <div className="flex flex-wrap gap-1.5 px-4 pb-1">
            {unfinished && (
              <button type="button" className="btn btn-go" onClick={() => setComposing(unfinished)}>
                Continue your draft
              </button>
            )}
            {options.map((option, index) => (
              <button
                key={option.id}
                type="button"
                className={clsx("btn max-w-full", index || unfinished ? "btn-line" : "btn-go")}
                onClick={() => pick(option.id)}
              >
                <span className="truncate">{option.label}</span>
              </button>
            ))}
            <button
              type="button"
              className="btn btn-line"
              onClick={() => (ai ? talk() : unfinished ? setComposing(unfinished) : compose(""))}
            >
              {ai ? "In your words" : options.length ? "Write it" : "Reply"}
            </button>
          </div>
        </div>
      )}
      {opened && (
        <button
          type="button"
          data-answering=""
          className="btn btn-text mt-1 ml-4 self-start px-3 wide:hidden"
          onClick={shut}
        >
          <ArrowLeft size={15} aria-hidden="true" /> Back to the mail
        </button>
      )}
      <div
        className={clsx(
          "min-h-0 flex-1 overflow-y-auto px-4 pb-3 wide:px-6 wide:pt-5",
          !opened && "max-wide:hidden",
        )}
      >
        <p className="px-4 pb-2 text-sm text-soft">
          <Recipients to={to} cc={cc} />
        </p>
        {planned?.sendAt && (
          <p className="px-4 pb-3">
            <span className="font-semibold">Your reply leaves {coming(planned.sendAt)}.</span>{" "}
            <button type="button" className="link" onClick={() => go("drafts")}>
              Change or stop it
            </button>
          </p>
        )}
        <FollowUpLine threadId={thread.id} className="px-4 pb-3" />
        {unfinished && picked === null && (
          <button
            type="button"
            className="mb-1 flex w-full items-baseline gap-3 rounded-lg px-4 py-2.5 text-left hover:bg-hover"
            onClick={() => setComposing(unfinished)}
          >
            <span className="font-semibold">Continue your draft</span>
            <span aria-hidden="true" className="key ml-auto self-center text-soft max-wide:hidden">
              R
            </span>
          </button>
        )}
        <ul className="grid grid-cols-1 gap-1">
          {options.map((option, index) => {
            const number = index + 1 - (options.length - choices.length);
            const key = numbers && number > 0 && (
              <span aria-hidden="true" className="key max-wide:hidden">
                {number}
              </span>
            );
            if (option.id !== picked)
              return (
                <li key={option.id} className={clsx(picked !== null && "max-wide:hidden")}>
                  <button
                    type="button"
                    onClick={() => pick(option.id)}
                    className="flex w-full items-start gap-3 rounded-lg px-4 py-2.5 text-left hover:bg-hover active:translate-y-px"
                  >
                    {key}
                    <span className="min-w-0 flex-1">
                      <span className="block leading-5 font-semibold">{option.label}</span>
                      <span className="mt-0.5 block truncate text-soft">
                        {preview(texts[option.id] ?? option.text)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            return (
              <li key={option.id}>
                <FileDrop
                  add={attachments.add}
                  className="sheet arrive rounded-lg px-4 pt-3 pb-3 shadow-sheet"
                >
                  <p className="mb-3 flex items-center gap-3 leading-5 font-semibold">
                    {key}
                    {option.label}
                    <button
                      type="button"
                      className="btn btn-text -my-2 -mr-2 ml-auto px-2 wide:hidden"
                      onClick={() => compose(current)}
                    >
                      Full editor
                    </button>
                  </p>
                  {say.isPending && !current && (
                    <div className="grid gap-3 pt-1" role="status" aria-label="Writing">
                      <span className="wait h-3.5 w-1/4" />
                      <span className="wait h-3.5 w-11/12" />
                      <span className="wait h-3.5 w-3/5" />
                    </div>
                  )}
                  <AnswerText
                    ref={editor}
                    label={`Reply: ${option.label}`}
                    value={current}
                    readOnly={say.isPending}
                    onChange={(text) => {
                      setTaken(null);
                      setTexts((all) => ({ ...all, [option.id]: text }));
                    }}
                    onSend={() => trySend()}
                    onLeave={() => send.current?.focus()}
                  />
                  {signature.trim() && (
                    <p
                      className="letter mt-3 whitespace-pre-wrap text-soft"
                      title="Your signature. It is added when this is sent."
                    >
                      <span className="sr-only">Your signature, added when this is sent: </span>
                      {signature.trim()}
                    </p>
                  )}
                  <FileList attachments={attachments} />
                  <div className="mt-4 -ml-1.5">
                    <AnswerFollowUp
                      letter={{
                        mailboxId: thread.mailboxId,
                        threadId: thread.id,
                        to,
                        html: textToHtml(current),
                      }}
                      choice={followUp}
                      onChange={setFollowUp}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <SendButton
                      ref={send}
                      keys="Enter"
                      label={
                        say.isPending
                          ? "Writing"
                          : uploading
                            ? "Adding files"
                            : gap
                              ? "Fill in the gap"
                              : "Send"
                      }
                      disabled={say.isPending || uploading || !current.trim()}
                      later={later}
                      onLater={(open) => (open && editor.current?.fillGap()) || setLater(open)}
                      onSend={trySend}
                    />
                    <AttachButton add={attachments.add} />
                    <OfferTimes
                      threadId={thread.id}
                      onInsert={(text) => editor.current?.insert(text)}
                    />
                    <SavedTextMenu
                      to={to[0]}
                      me={name}
                      current={current.trim() ? { html: textToHtml(current), subject: "" } : null}
                      onInsert={({ text }) => editor.current?.insert(text)}
                    />
                    <button
                      type="button"
                      className="btn-icon"
                      aria-pressed={track}
                      aria-label="Track opens"
                      title={track ? "Tracking opens" : "Track opens"}
                      onClick={() => setTrack(!track)}
                    >
                      {track ? <Eye size={17} /> : <EyeSlash size={17} />}
                    </button>
                    <button
                      type="button"
                      className="btn btn-text ml-auto max-wide:hidden"
                      title="Change who it goes to, or add formatting (R)"
                      onClick={() => compose(current)}
                    >
                      Full editor
                    </button>
                  </div>
                  <ClashNote {...clash} />
                  {taken && (
                    <p role="alert" className="mt-2 font-medium text-pretty text-ember">
                      {taken}
                    </p>
                  )}
                  {track && <TrackNote canTrack={canTrack} />}
                </FileDrop>
              </li>
            );
          })}
        </ul>
        {loading && !options.length && (
          <div className="grid gap-4 px-4 py-3" role="status" aria-label="Loading ready answers">
            <span className="wait h-4 w-2/5" />
            <span className="wait h-4 w-4/5" />
            <span className="wait h-4 w-1/3" />
          </div>
        )}
        {reading && !loading && (
          <div className="grid gap-4 px-4 py-1" role="status">
            <p>Autopilot is reading this. Its answers show up here in a moment.</p>
            <span className="wait h-4 w-2/5" />
            <span className="wait h-4 w-4/5" />
          </div>
        )}
        {!loading && !reading && !options.length && !unfinished && !(waiting && followed) && (
          <p className="px-4 py-1 text-soft">
            {waiting
              ? days && differenceInCalendarDays(new Date(), thread.lastMessageAt) < days
                ? `Autopilot writes a nudge after ${days === 1 ? "a day" : `${days} days`} without an answer.`
                : "No nudge is ready yet."
              : thread.lane === "reply" && thread.status === "inbox"
                ? ai
                  ? "No answer is ready for this one."
                  : "Ready answers need an AI model. You can write this one yourself."
                : "This one doesn't ask for an answer."}
          </p>
        )}
      </div>

      <div
        className={clsx(
          "grid gap-1.5 px-4 pt-1 max-wide:pb-3 wide:px-6",
          !opened && "max-wide:hidden",
        )}
      >
        {picked === null && thread.lane === "reply" && to[0] && (
          <OfferTimes
            threadId={thread.id}
            onInsert={(text) => {
              const [name] = (to[0]?.name ?? "").split(" ");
              setTexts((all) => ({ ...all, [OWN]: `Hi${name ? ` ${name}` : ""},\n\n${text}` }));
              setPicked(OWN);
            }}
          >
            <button type="button" className="btn btn-text justify-self-start px-4">
              Offer times you have free
            </button>
          </OfferTimes>
        )}
        {ai ? (
          <form
            className="flex items-center gap-2 rounded-lg border border-soft pr-1 pl-4 focus-within:outline-2 focus-within:outline-ink"
            onSubmit={(event) => {
              event.preventDefault();
              sayIt();
            }}
          >
            <input
              ref={words}
              aria-label={picked === null ? "Say it in your own words" : "Change this answer"}
              className="h-11 min-w-0 flex-1 bg-transparent text-lg outline-none"
              placeholder={
                picked === null ? "Say it in your own words" : "Change it: shorter, or add a date"
              }
              value={instruction}
              disabled={say.isPending}
              onChange={(event) => setInstruction(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                event.currentTarget.blur();
              }}
            />
            <Mic value={instruction} onChange={setInstruction} />
            {say.isPending ? (
              <button type="button" className="btn btn-line" onClick={say.stop}>
                Stop
              </button>
            ) : instruction.trim() ? (
              <button type="submit" className="btn btn-go">
                {picked === null ? "Write it" : "Change it"}
              </button>
            ) : (
              <span aria-hidden="true" className="key mr-2.5 text-soft max-wide:hidden">
                W
              </span>
            )}
          </form>
        ) : (
          <button
            type="button"
            className={clsx("btn justify-start px-4", options.length ? "btn-text" : "btn-line")}
            onClick={() => compose(current)}
          >
            Write a reply{" "}
            <span aria-hidden="true" className="key ml-auto max-wide:hidden">
              R
            </span>
          </button>
        )}
        {say.isError && say.error.name !== "AbortError" && (
          <p role="alert" className="px-4 text-sm font-medium text-ember">
            {say.error.message}
          </p>
        )}
      </div>
    </>
  );
}

function Recipients({ to, cc }: { to: Person[]; cc: Person[] }) {
  const names = (people: Person[]) =>
    people.map((person, index) => (
      <span key={person.address} title={person.address}>
        {index > 0 && ", "}
        <span className="font-semibold text-ink">{personName(person)}</span>
      </span>
    ));
  if (!to.length) return "No one to reply to";
  return (
    <>
      To {names(to)}
      {cc.length > 0 && <>, copy to {names(cc)}</>}
    </>
  );
}

export function TrackNote({ canTrack }: { canTrack: boolean }) {
  return (
    <p className="mt-2 text-sm text-soft">
      {canTrack
        ? "You'll see when this is opened and which links are clicked. Some mail apps hide opens."
        : "This server runs on your own computer, so mail apps can't report back to it yet. Opens will show once it has a public address."}
    </p>
  );
}

/** Turns an instruction into a reply, word by word as the model writes it. */
function useOwnWords(threadId: string) {
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const stop = () => abort.current?.abort();
  const write = useMutation({
    mutationFn: async ({
      instruction,
      current,
      onText,
    }: {
      instruction: string;
      current?: string;
      onText: (text: string) => void;
    }) => {
      abort.current = new AbortController();
      let text = "";
      await readStream<{ type: "text"; text: string } | { type: "error"; message: string }>(
        "/api/draft",
        { threadId, instruction, current },
        (event) => {
          if (event.type === "error") throw new Error(event.message);
          text += event.text;
          onText(text);
        },
        abort.current.signal,
      );
      if (!text.trim())
        throw new Error("The AI model sent back nothing. Try saying it differently.");
    },
  });
  return { ...write, stop };
}

/** One thing you can do, with its key beside it. */
export function Act({
  name,
  keys,
  ...rest
}: { name: string; keys?: string } & React.ComponentProps<"button">) {
  return (
    <button type="button" className="btn btn-text px-2" aria-keyshortcuts={keys} {...rest}>
      {keys && (
        <span aria-hidden="true" className="key max-wide:hidden">
          {keys}
        </span>
      )}
      {name}
    </button>
  );
}

export const Acts = ({ children }: { children: React.ReactNode }) => (
  <div className="acts flex min-h-12 flex-wrap items-center gap-0.5 px-4 py-1.5 wide:px-7">
    {children}
  </div>
);
