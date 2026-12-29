import { ArrowLeft, CaretRight } from "@phosphor-icons/react";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Email } from "@/lib/agent";
import { personName, planTime } from "@/lib/format";
import { go, leaveTaskPage, openTaskPage, useRoute } from "@/lib/routes";
import type { Call } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { usePreferences } from "@/lib/use-preferences";
import { useTask } from "@/lib/use-tasks";
import { Act, Acts } from "./answer";
import { Decide, EmailSheet, leavingWords, SendingNotes, useSending } from "./approval";
import { Side, useDesk } from "./desk";
import { TaskTable } from "./task-table";

/** Something of a task that needs room: emails to look through, or a list it made. */
export function TaskPage({ task: id, list, call: callId }: Props) {
  const { view, open } = useDesk();
  const { data: task, isError } = useTask(id);
  const calls = task?.events.flatMap((event) => event.call ?? []) ?? [];
  const call = calls.find((c) => c.id === callId);
  // Corrected emails are a new question. The old ones must not stand next to it.
  const newer = calls.find((c) => c.tool === "send_drafts" && c.state === "waiting");
  const next = call && call.state !== "waiting" ? newer?.id : undefined;
  useEffect(() => {
    if (next) openTaskPage(id, { call: next }, { replace: true });
  }, [id, next]);
  // Also while one of the emails is being changed on top of it.
  const beside = useRoute().task === id;
  const leave = () => leaveTaskPage(id);
  useKeys(view.kind === "context" || view.kind === "task" ? { Escape: leave } : {}, 4);
  const back = (
    <button
      type="button"
      className="btn btn-text ml-auto min-h-10"
      onClick={() => open({ kind: "task", id })}
    >
      Back to the task
    </button>
  );
  if ((isError && !task) || (task && !call && !list))
    return (
      <div className="column grid justify-items-start gap-4 pt-16">
        <h1 className="flare text-3xl">This is not here any more</h1>
        <button
          type="button"
          className="btn btn-go"
          onClick={() => go("tasks", null, { alone: true })}
        >
          See all tasks
        </button>
      </div>
    );
  if (!task)
    return (
      <div className="column grid gap-4 pt-10" role="status" aria-label="Loading">
        <span className="wait h-8 w-1/3" />
        <span className="wait h-4 w-2/3" />
      </div>
    );
  return (
    <>
      {list ? (
        <TaskTable key={list} task={task} name={list} onLeave={leave} />
      ) : (
        call && <Review key={call.id} call={call} beside={beside} onLeave={leave} />
      )}
      {/* The question is never out of reach, also when its task is closed or on a phone. */}
      {!beside && (
        <Side>
          {call?.state === "waiting" ? (
            <div className="px-4 pt-3 wide:mt-auto wide:px-6 wide:pb-2">
              <Decide call={call} taskId={id} keys={view.kind === "context"}>
                {back}
              </Decide>
            </div>
          ) : (
            <Acts>{back}</Acts>
          )}
        </Side>
      )}
    </>
  );
}
type Props = { task: string; list?: string; call?: string };

export function PageHead({
  title,
  onLeave,
  children,
}: {
  title: string;
  onLeave: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 pt-3 pb-4 wide:pr-6 wide:pl-7">
      <button type="button" className="btn btn-text -ml-2.5 px-2.5" onClick={onLeave}>
        <ArrowLeft size={16} aria-hidden="true" /> Back
        <span aria-hidden="true" className="key max-wide:hidden">
          Esc
        </span>
      </button>
      <div className="min-w-0 flex-1 basis-[18rem]">
        <h1 className="flare pt-0.5 text-2xl break-words">{title}</h1>
        {children}
      </div>
    </header>
  );
}

type Show = "all" | "unknown" | "gaps";

/** Every email of an approval, to page through before anything is sent. */
function Review({
  call,
  beside,
  onLeave,
}: {
  call: Call;
  /** The task is open next to it, with the times and the buttons. */
  beside: boolean;
  onLeave: () => void;
}) {
  const { view, open } = useDesk();
  const { sendPerDay } = usePreferences();
  const sending = useSending(call);
  const { emails, drafts, strangers, unknown, gaps, current, leaveOut } = sending;
  const waits = call.state === "waiting";
  const [show, setShow] = useState<Show>("all");
  const [words, setWords] = useState("");
  const [at, setAt] = useState<string | null>(null);
  /** On a phone the list and the email take turns. */
  const [reading, setReading] = useState(false);

  const filter = words.trim().toLowerCase();
  const chosen = show === "unknown" ? unknown : show === "gaps" ? gaps : emails;
  const rows = chosen.filter((email) => {
    if (!filter) return true;
    const { to, cc, subject } = current(email);
    return [subject, ...[...to, ...cc].flatMap((p) => [p.name, p.address])].some((text) =>
      text.toLowerCase().includes(filter),
    );
  });
  const found = rows.findIndex((email) => email.id === at);
  // When the open one is left out, the next one takes its place.
  const place = useRef(0);
  const index = found >= 0 ? found : Math.max(0, Math.min(place.current, rows.length - 1));
  place.current = index;
  const email = rows[index];
  const step = (by: 1 | -1) => {
    const next = rows[index + by];
    if (next) setAt(next.id);
  };
  const draft = email && drafts.get(email.id);
  const change = () => draft && open({ kind: "write", draft, edit: true });
  const drop = () => email && leaveOut(email.id);

  const sheet = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every email is read from its top
  useEffect(() => {
    sheet.current?.scrollTo({ top: 0 });
  }, [email?.id]);

  const free = view.kind === "context" || view.kind === "task";
  useKeys(
    free
      ? {
          j: () => step(1),
          ArrowDown: () => step(1),
          k: () => step(-1),
          ArrowUp: () => step(-1),
          r: waits && change,
          "#": waits && drop,
        }
      : {},
    2,
  );

  const tabs: [Show, string, number][] = [
    ["all", "All", emails.length],
    ["unknown", "New addresses", unknown.length],
    ["gaps", "Something missing", gaps.length],
  ];
  const one = emails.length === 1;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={clsx(reading && "max-wide:hidden")}>
        <PageHead
          title={waits ? `${emails.length} ${one ? "email" : "emails"} to look at` : call.label}
          onLeave={onLeave}
        >
          <div className="mt-1.5 max-w-[62ch] text-pretty">
            {waits ? (
              <>
                {!beside && <p className="text-soft">{leavingWords(emails, sendPerDay)}</p>}
                <SendingNotes sending={sending} />
              </>
            ) : (
              <p className="text-soft">
                {call.state === "refused"
                  ? "These were not sent."
                  : "You said yes to these. Until one has left, you can stop it in Drafts."}
              </p>
            )}
          </div>
        </PageHead>
      </div>
      <div className="grid min-h-0 flex-1 border-t wide:grid-cols-[minmax(15rem,21rem)_minmax(0,1fr)]">
        <section
          aria-label="The emails"
          className={clsx("flex min-h-0 flex-col wide:border-r", reading && "max-wide:hidden")}
        >
          {emails.length > 8 && (
            <div className="grid gap-2 px-3 pt-3 pb-2">
              <input
                type="search"
                aria-label="Find a person or subject"
                placeholder="Find a person or subject"
                className="input min-h-9! py-1! wide:text-base!"
                value={words}
                onChange={(event) => setWords(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.stopPropagation();
                  if (words) setWords("");
                  else event.currentTarget.blur();
                }}
              />
              {tabs.some(([id, , n]) => id !== "all" && n > 0) && (
                <div className="flex flex-wrap gap-0.5" role="radiogroup" aria-label="Show">
                  {tabs.map(
                    ([id, name, n]) =>
                      (id === "all" || n > 0) && (
                        <label
                          key={id}
                          className="cursor-pointer rounded-md px-2 py-1 text-soft hover:bg-hover has-checked:bg-field has-checked:font-semibold has-checked:text-ink has-focus-visible:outline-2 has-focus-visible:outline-ink"
                        >
                          <input
                            type="radio"
                            name="show"
                            className="sr-only"
                            checked={show === id}
                            onChange={() => setShow(id)}
                          />
                          {name} {n}
                        </label>
                      ),
                  )}
                </div>
              )}
            </div>
          )}
          <ol className="relative min-h-0 flex-1 overflow-y-auto p-1.5">
            {rows.map((row) => (
              <Row
                key={row.id}
                email={row}
                now={current(row)}
                here={row === email}
                look={unknown.includes(row) || gaps.includes(row)}
                onOpen={() => {
                  setAt(row.id);
                  setReading(true);
                }}
              />
            ))}
            {!rows.length && (
              <li className="px-3 py-4 text-soft">
                {emails.length ? "Nobody here fits that." : "All of them are left out."}
              </li>
            )}
          </ol>
        </section>
        <section
          aria-label="The open email"
          className={clsx("flex min-h-0 flex-col", !reading && "max-wide:hidden")}
        >
          <button
            type="button"
            className="btn btn-text mt-2 ml-2 self-start px-2.5 wide:hidden"
            onClick={() => setReading(false)}
          >
            <ArrowLeft size={16} aria-hidden="true" /> All {emails.length}
          </button>
          <div ref={sheet} className="min-h-0 flex-1 overflow-y-auto px-3 py-3 wide:p-6">
            {email && (
              <div key={email.id} className="mx-auto max-w-[42rem]">
                {email.sendAt && waits && (
                  <p className="mb-2.5 px-4 text-soft wide:px-5">
                    Leaves {planTime(email.sendAt).replace(/^To/, "to")}
                  </p>
                )}
                <EmailSheet
                  email={email}
                  known={draft}
                  strangers={strangers}
                  findings={sending.findingsOf(email)}
                />
              </div>
            )}
          </div>
          {email && (
            <div className="flex min-h-12 flex-wrap items-center gap-0.5 border-t px-2 py-1.5 wide:px-4">
              <span className="flex items-center">
                <Act name="Before" keys="K" disabled={index === 0} onClick={() => step(-1)} />
                <Act
                  name="Next"
                  keys="J"
                  disabled={index >= rows.length - 1}
                  onClick={() => step(1)}
                />
                <span className="px-2 text-soft">
                  {index + 1} of {rows.length}
                </span>
              </span>
              {waits && (
                <span className="ml-auto flex">
                  <Act name="Change it" keys="R" disabled={!draft} onClick={change} />
                  <Act name="Leave out" keys="#" onClick={drop} />
                </span>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Row({
  email,
  now,
  here,
  look,
  onOpen,
}: {
  email: Email;
  now: Pick<Email, "to" | "subject">;
  here: boolean;
  look: boolean;
  onOpen: () => void;
}) {
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (here) item.current?.scrollIntoView({ block: "nearest" });
  }, [here]);
  const names = useMemo(() => now.to.map(personName).join(", "), [now]);
  return (
    <li ref={item} className="scroll-my-1.5">
      <button
        type="button"
        aria-current={here || undefined}
        onClick={onOpen}
        className={clsx(
          "grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded-md px-2.5 py-2 text-left -outline-offset-2",
          here ? "wide:field max-wide:hover:bg-hover" : "hover:bg-hover",
        )}
      >
        <span className={clsx("truncate font-semibold", look && "text-ember")}>{names}</span>
        <span className="text-sm text-soft">
          {email.sendAt ? planTime(email.sendAt) : ""}
          <CaretRight size={12} className="ml-1.5 inline wide:hidden" aria-hidden="true" />
        </span>
        <span className="col-span-2 truncate text-soft">{now.subject || "No subject"}</span>
      </button>
    </li>
  );
}
