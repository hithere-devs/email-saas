import clsx from "clsx";
import { useMemo, useRef, useState } from "react";
import {
  type Approval,
  approvalOf,
  cellText,
  columnLabel,
  type Email,
  repeats,
  span,
  unknownIn,
} from "@/lib/agent";
import { cleanPlain } from "@/lib/clean-html";
import { coming, fileSize, personName, planTime, plural } from "@/lib/format";
import { findGap } from "@/lib/gaps";
import { openTaskPage, useRoute } from "@/lib/routes";
import type { Call, Outgoing, Person } from "@/lib/trpc";
import { useKeys } from "@/lib/use-keys";
import { usePreferences } from "@/lib/use-preferences";
import { useBatch, useDraft, useTaskActions } from "@/lib/use-tasks";
import { useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { RuleMatches } from "./rule-matches";

const both = ({ name, address }: Person) => (name ? `${name} <${address}>` : address);

/** One email that waits for a yes, whole, the way it is now and not as it was first written. */
export function EmailSheet({
  email,
  known,
  strangers,
  findings = [],
  editable,
}: {
  email: Email;
  /** Its draft, when the list of drafts has it. */
  known?: Outgoing;
  strangers: string[];
  /** What a second reader would change. */
  findings?: { quote: string; why: string }[];
  editable?: boolean;
}) {
  const { open } = useDesk();
  const draft = useDraft(email.id, known);
  const now = draft ?? email;
  const html = useMemo(() => (draft ? cleanPlain(draft.html) : null), [draft]);
  const unknown = unknownIn(now, strangers);
  const gap = findGap(draft?.html ?? email.text);
  const copies: [string, Person[]][] = [
    ["copy to", now.cc],
    ["hidden copy to", draft?.bcc ?? []],
  ];
  return (
    <article className="sheet rounded-lg px-4 pt-3.5 pb-4 shadow-sheet wide:px-5">
      <p className="break-words text-soft">
        To <span className="font-semibold text-ink">{now.to.map(both).join(", ")}</span>
        {copies.map(
          ([words, people]) =>
            people.length > 0 && (
              <span key={words}>
                , {words}{" "}
                <span className="font-semibold text-ink">{people.map(both).join(", ")}</span>
              </span>
            ),
        )}
        {draft && <MailboxTag id={draft.mailboxId} className="ml-2" />}
      </p>
      {unknown.length > 0 && (
        <p className="mt-1.5 font-medium text-pretty text-ember">
          New to you: {unknown.map((p) => p.address).join(", ")}. You never gave{" "}
          {unknown.length === 1 ? "this address or wrote to it" : "these or wrote to them"}, so
          check where {unknown.length === 1 ? "it comes" : "they come"} from.
        </p>
      )}
      {gap && (
        <p className="mt-1.5 font-medium text-pretty text-ember">
          Something is still missing here: {gap.text}
        </p>
      )}
      {findings.length > 0 && (
        <div className="mt-2 rounded-md bg-hover px-3 py-2.5 text-pretty">
          <p className="font-semibold">The second reader is not sure about this</p>
          <ul className="mt-1 grid gap-1">
            {findings.map((f) => (
              <li key={`${f.quote} ${f.why}`}>
                <q className="font-medium text-ember">{f.quote}</q>{" "}
                <span className="text-soft">{f.why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <h3
        className={clsx(
          "mt-2.5 text-lg font-semibold text-pretty",
          isBare(draft ?? undefined) && "text-ember",
        )}
      >
        {now.subject || "No subject"}
      </h3>
      {html === null ? (
        <div className="letter mt-2.5 whitespace-pre-wrap">{email.text}</div>
      ) : (
        // biome-ignore lint/security/noDangerouslySetInnerHtml: cleanPlain keeps bare structure only
        <div className="letter mt-2.5" dangerouslySetInnerHTML={{ __html: html }} />
      )}
      {draft && draft.files.length > 0 && (
        <ul className="mt-3 grid gap-1">
          {draft.files.map((file) => (
            <li key={file.id} className="flex gap-2">
              <a className="link min-w-0 truncate" href={`/api/files/${file.id}`} download>
                {file.name}
              </a>
              <span className="shrink-0 text-soft">{fileSize(file.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {editable && draft && (
        <button
          type="button"
          className="link mt-3.5"
          onClick={() => open({ kind: "write", draft, edit: true })}
        >
          Change it first
        </button>
      )}
    </article>
  );
}

/** When the emails leave, in one or two sentences. */
export function leavingWords(emails: Email[], perDay: number) {
  const when = span(emails);
  const one = emails.length === 1;
  if (!when) return `${one ? "It leaves" : "They leave"} right after your yes.`;
  if (one) return `It leaves ${coming(when.first)}.`;
  if (when.first.getTime() === when.last.getTime()) return `All leave ${coming(when.first)}.`;
  const days = when.last.getTime() - when.first.getTime() > 20 * 3_600_000;
  return `The first leaves ${coming(when.first)}, the last ${coming(when.last)}.${
    days ? ` That is your pace of ${perDay} a day.` : ""
  }`;
}

/** A reply takes the subject of its conversation. Anything else without one looks like a mistake. */
const isBare = (draft: Omit<Outgoing, "refusedWith"> | undefined) =>
  Boolean(draft && !draft.threadId && !draft.subject.trim());

const cleanText = (text: string) =>
  text
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Everything about a set of emails that waits, with what was changed since it was asked. */
export function useSending(call: Call) {
  const batch = useBatch(call.id);
  const approval = useMemo(() => approvalOf(call), [call]);
  const send = approval.kind === "send" ? approval : null;
  const strangers = send?.strangers ?? [];
  const checked = send?.checked ?? [];
  // Changed words were not read again, so what was found in the old ones no longer counts.
  const findingsOf = (email: Email) => {
    const draft = batch.drafts.get(email.id);
    const same = !draft || !email.text || cleanText(draft.html) === cleanText(email.text);
    return (same && checked.find((c) => c.id === email.id)?.findings) || [];
  };
  // Afterwards a sent email is no draft either, and that does not mean it was left out.
  const waits = call.state === "waiting";
  const emails = send?.emails.filter((email) => !waits || !batch.isOut(email.id)) ?? [];
  const current = (email: Email) => batch.drafts.get(email.id) ?? email;
  const text = (email: Email) => batch.drafts.get(email.id)?.html ?? email.text;
  return {
    ...batch,
    emails,
    strangers,
    current,
    findingsOf,
    doubtful: emails.filter((email) => findingsOf(email).length),
    /** Nobody could read these a second time. */
    unread: emails.filter((email) => checked.find((c) => c.id === email.id)?.unread),
    twice: send?.twice ?? [],
    never: send?.never ?? [],
    unknown: emails.filter((email) => unknownIn(current(email), strangers).length),
    gaps: emails.filter((email) => findGap(text(email))),
    bare: emails.filter((email) => isBare(batch.drafts.get(email.id))),
  };
}

/** What needs a look before a yes, said once above the emails. */
export function SendingNotes({ sending }: { sending: ReturnType<typeof useSending> }) {
  const { unknown, gaps, bare, emails, doubtful, unread } = sending;
  if (
    emails.length < 2 ||
    !(unknown.length || gaps.length || bare.length || doubtful.length || unread.length)
  )
    return null;
  return (
    <div className="grid gap-1 font-medium text-pretty text-ember">
      {doubtful.length > 0 && (
        <p>
          The second reader is not sure about {doubtful.length === 1 ? "one" : doubtful.length} of
          them. They come first below.
        </p>
      )}
      {unread.length > 0 && (
        <p>
          {unread.length === emails.length ? "They were" : `${unread.length} of them were`} not
          checked by the second reader, because the AI model did not answer.
        </p>
      )}
      {unknown.length > 0 && (
        <p>
          {unknown.length === 1
            ? "One goes to an address you never gave or wrote to."
            : `${unknown.length} go to addresses you never gave or wrote to.`}
        </p>
      )}
      {gaps.length > 0 && (
        <p>
          {gaps.length === 1
            ? "One still has something missing, marked in [brackets]."
            : `${gaps.length} still have something missing, marked in [brackets].`}
        </p>
      )}
      {bare.length > 0 && (
        <p>
          {bare.length === emails.length
            ? "None of them has a subject."
            : bare.length === 1
              ? "One has no subject."
              : `${bare.length} have no subject.`}
        </p>
      )}
    </div>
  );
}

function Sending({ call, taskId, keys }: { call: Call; taskId: string; keys: boolean }) {
  const sending = useSending(call);
  const { sendPerDay } = usePreferences();
  const { page } = useRoute();
  const { emails, drafts, strangers, unknown, gaps, bare, twice, never, current, leaveOut } =
    sending;
  const { doubtful, unread, findingsOf } = sending;
  const [only] = emails;
  const read = () => openTaskPage(taskId, { call: call.id });
  useKeys(keys && emails.length > 1 ? { o: read } : {}, 3);
  if (!only)
    return (
      <>
        <CardTitle>{call.label}</CardTitle>
        <p className="px-4 text-soft">All of them are left out, so there is nothing to send.</p>
      </>
    );
  // It counts along when emails are left out.
  const title = <CardTitle>{`Send ${plural(emails.length, "email")}`}</CardTitle>;
  if (emails.length === 1)
    return (
      <>
        {title}
        <p className="mb-3 px-4">{leavingWords(emails, sendPerDay)}</p>
        <EmailSheet
          email={only}
          known={drafts.get(only.id)}
          strangers={strangers}
          findings={findingsOf(only)}
          editable
        />
        {unread.length > 0 && (
          <p className="mt-2.5 px-4 text-sm text-pretty text-soft">
            The second reader could not look at this one, because the AI model did not answer.
          </p>
        )}
        <Twice addresses={twice} never={never} />
      </>
    );
  if (page?.call === call.id)
    return (
      <>
        {title}
        <p className="px-4 text-pretty">{leavingWords(emails, sendPerDay)}</p>
        <Twice addresses={twice} never={never} />
      </>
    );
  // The ones that need a look come first, so four lines are enough to see what matters.
  const look = new Set([
    ...doubtful,
    ...unknown,
    ...gaps,
    ...(bare.length < emails.length ? bare : []),
  ]);
  const first = [...look, ...emails.filter((email) => !look.has(email))].slice(
    0,
    Math.max(4, Math.min(look.size, 6)),
  );
  return (
    <>
      {title}
      <p className="mb-3 px-4 text-pretty">{leavingWords(emails, sendPerDay)}</p>
      <div className="sheet overflow-hidden rounded-lg shadow-sheet">
        <div className="px-4 not-empty:pt-3">
          <SendingNotes sending={sending} />
        </div>
        <ul className="py-1.5">
          {first.map((email) => {
            const now = current(email);
            return (
              <li key={email.id} className="flex items-start hover:bg-hover">
                <button type="button" className="min-w-0 flex-1 px-4 py-2 text-left" onClick={read}>
                  <span className="flex items-baseline gap-2">
                    <span
                      className={clsx(
                        "min-w-0 truncate font-semibold",
                        look.has(email) && "text-ember",
                      )}
                    >
                      {now.to.map(personName).join(", ")}
                    </span>
                    {email.sendAt && !look.has(email) && (
                      <span className="ml-auto shrink-0 text-sm text-soft">
                        {planTime(email.sendAt)}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-soft">{now.subject || "No subject"}</span>
                </button>
                {look.has(email) && (
                  <button
                    type="button"
                    className="btn btn-text mt-1.5 mr-2 px-2 hover:bg-line!"
                    onClick={() => leaveOut(email.id)}
                  >
                    Leave out
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <div className="border-t px-4 py-3">
          <button type="button" className="btn btn-line" onClick={read}>
            Read all {emails.length}{" "}
            <span aria-hidden="true" className="key max-wide:hidden">
              O
            </span>
          </button>
        </div>
      </div>
      <Twice addresses={twice} never={never} />
    </>
  );
}

/** Who gets nothing after a yes, and why. */
const Twice = ({ addresses, never }: { addresses: string[]; never: string[] }) => (
  <div className="mt-2.5 grid gap-1 px-4 text-sm text-pretty text-soft empty:hidden">
    {addresses.length > 0 && (
      <p>Left out, because they already get an email from this task: {addresses.join(", ")}.</p>
    )}
    {never.length > 0 && (
      <p>Left out, because they are on your never write to list: {never.join(", ")}.</p>
    )}
  </div>
);

/** Long text that opens in place, so the decision stays in sight. */
export function Folded({
  text,
  lines = 10,
  code,
}: {
  text: string;
  lines?: number;
  code?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const all = text.split("\n");
  const long = all.length > lines + 3 || text.length > lines * 160;
  const shown =
    long && !open
      ? all
          .slice(0, lines)
          .join("\n")
          .slice(0, lines * 120)
      : text;
  return (
    <div>
      <pre
        tabIndex={code ? 0 : undefined}
        className={clsx(
          "rounded-md bg-hover px-3.5 py-3",
          code
            ? "overflow-x-auto font-mono text-sm leading-relaxed"
            : "font-sans leading-normal break-words whitespace-pre-wrap",
        )}
      >
        {shown}
      </pre>
      {long && (
        <button type="button" className="link mt-1.5" onClick={() => setOpen(!open)}>
          {open
            ? "Show less"
            : all.length > lines + 3
              ? `Show all ${all.length} lines`
              : "Show all"}
        </button>
      )}
    </div>
  );
}

const Fact = ({ name, children }: { name: string; children: React.ReactNode }) => (
  <div className="mt-3 first:mt-0">
    <dt className="text-sm text-soft">{name}</dt>
    <dd className="mt-0.5 break-words">{children}</dd>
  </div>
);

const isPlain = (value: unknown) => typeof value !== "object" || value === null;

/**
 * Any data as names and values, for tools this app knows nothing about. Nothing is cut off to the
 * side, because all of it is what someone says yes to.
 */
export function Values({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (isPlain(value)) {
    const words = cellText(value);
    if (!words.trim()) return <span className="text-soft">Nothing</span>;
    if (words.length > 1500) return <Folded text={words} />;
    return <span className="break-words whitespace-pre-wrap">{words}</span>;
  }
  const entries = Object.entries(value as object);
  if (!entries.length) return <span className="text-soft">Nothing</span>;
  if (Array.isArray(value) && value.every(isPlain))
    return <span className="break-words">{value.map(cellText).join(", ")}</span>;
  if (depth > 2 || entries.length > 30)
    return <Folded text={JSON.stringify(value, null, 2)} lines={20} />;
  return (
    <dl className={clsx(depth > 0 && "mt-1 border-l pl-3")}>
      {entries.map(([name, v]) => (
        <Fact key={name} name={Array.isArray(value) ? `${Number(name) + 1}` : columnLabel(name)}>
          <Values value={v} depth={depth + 1} />
        </Fact>
      ))}
    </dl>
  );
}

/** Written in the person's own time, without a zone. */
const planStart = (start: string) => {
  const at = new Date(start);
  return Number.isNaN(at.getTime()) ? start : coming(at);
};

/** What a tool made by the agent does and may reach. Also used in the settings. */
export function ToolFacts({
  hosts,
  inputs,
  code,
  children,
}: {
  hosts: string[];
  inputs: [string, string][];
  code: string;
  children?: React.ReactNode;
}) {
  return (
    <dl className="mt-3">
      <Fact name="What it may reach">
        {hosts.length ? (
          <span className="font-semibold">Only {hosts.join(", ")}</span>
        ) : (
          "Nothing on the web, no files and no mail. Only what it is given."
        )}
      </Fact>
      {inputs.length > 0 && (
        <Fact name="What it is given">
          {inputs.map(([name, what]) => (
            <span key={name} className="block text-pretty">
              <span className="font-medium">{columnLabel(name)}</span>
              {what && <span className="text-soft">, {what}</span>}
            </span>
          ))}
        </Fact>
      )}
      {children}
      <Fact name="Its code">
        <div className="mt-1">
          <Folded code text={code} lines={8} />
        </div>
      </Fact>
    </dl>
  );
}

/** Everything the plan allows, with ways to allow less. Nothing here can make it more. */
function Agree({
  approval,
  limits,
  onLimits,
}: {
  approval: Extract<Approval, { kind: "agree" }>;
  limits: Limits;
  onLimits: (limits: Limits) => void;
}) {
  const { steps, people, send, trash } = approval;
  const [all, setAll] = useState(false);
  const out = new Set(limits.without);
  const fresh = people.filter((p) => !p.known);
  // The ones to look at come first.
  const order = [...fresh, ...people.filter((p) => p.known)];
  const shown = all ? order : order.slice(0, 6);
  return (
    <>
      <ol className="grid gap-1">
        {steps.map((step, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps have no other name
          <li key={`${step} ${i}`} className="flex gap-2.5 text-pretty">
            <span className="w-4 shrink-0 text-soft">{i + 1}</span>
            {step}
          </li>
        ))}
      </ol>
      {send > 0 && (
        <div className="mt-4 border-t pt-3">
          <p className="font-semibold">
            Up to {plural(limits.send ?? send, "email")}, only to{" "}
            {people.length === 1 ? "this address" : `these ${people.length - out.size} addresses`}
          </p>
          {fresh.length > 0 && (
            <p className="mt-0.5 text-pretty text-ember">
              You never wrote to {fresh.length === people.length ? "any" : fresh.length} of them
              before.
            </p>
          )}
          <ul className="mt-2 max-h-[18rem] overflow-y-auto">
            {shown.map((p) => {
              const on = !out.has(p.address);
              return (
                <li key={p.address}>
                  <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-1 hover:bg-hover">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-go"
                      checked={on}
                      onChange={() =>
                        onLimits({
                          ...limits,
                          without: on
                            ? [...out, p.address]
                            : [...out].filter((address) => address !== p.address),
                        })
                      }
                    />
                    <span className={clsx("min-w-0 truncate", !on && "text-soft line-through")}>
                      {p.name && <span className="font-medium">{p.name} </span>}
                      <span className={p.name ? "text-soft" : ""}>{p.address}</span>
                    </span>
                    {!p.known && <span className="ml-auto shrink-0 text-sm text-ember">New</span>}
                  </label>
                </li>
              );
            })}
          </ul>
          {people.length > 6 && (
            <button type="button" className="link mt-1" onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show all ${people.length}`}
            </button>
          )}
        </div>
      )}
      {trash > 0 && (
        <p className="mt-4 border-t pt-3 font-semibold">
          Up to {plural(trash, "conversation")} to the trash
        </p>
      )}
      <p className="mt-3 text-sm text-pretty text-soft">
        After your yes it does this without asking again. Anything beyond it still asks, and so does
        an email the second reader is not sure about.
      </p>
    </>
  );
}
export type Limits = { send?: number; trash?: number; without?: string[] };

function Shown({
  approval,
  onOpenThread,
}: {
  approval: Approval;
  onOpenThread: (id: string) => void;
}) {
  switch (approval.kind) {
    case "mail":
      return (
        <ul className="-mx-2 max-h-[22rem] overflow-y-auto">
          {approval.mail.map((mail) => (
            <li key={mail.id}>
              <button
                type="button"
                className="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left -outline-offset-2 hover:bg-hover"
                onClick={() => onOpenThread(mail.id)}
              >
                <span className="min-w-0 truncate font-medium">{mail.subject || "No subject"}</span>
                <span className="ml-auto max-w-[45%] shrink-0 truncate text-sm text-soft">
                  {mail.from}
                </span>
              </button>
            </li>
          ))}
          {!approval.mail.length && (
            <li className="px-2 text-soft">These conversations are gone.</li>
          )}
        </ul>
      );
    case "rule":
      return <RuleMatches rule={approval.rule} matches={approval.matches} ahead />;
    case "tool":
      return (
        <>
          <p className="text-pretty">{approval.description}</p>
          <ToolFacts {...approval}>
            <Fact name={approval.tried?.problem ? "The try failed" : "The try gave"}>
              {!approval.tried ? (
                "Nothing yet. It is tried after your yes, and only kept if that works."
              ) : approval.tried.problem ? (
                <span className="font-medium text-ember">{approval.tried.problem}</span>
              ) : (
                <div className="mt-1">
                  <Folded text={approval.tried.result ?? "Nothing"} lines={6} />
                </div>
              )}
            </Fact>
          </ToolFacts>
        </>
      );
    case "connect":
      return (
        <>
          <p className="text-pretty">{approval.why}</p>
          <dl className="mt-3">
            <Fact name="Address">
              <span className="font-medium break-all">{approval.url}</span>
            </Fact>
          </dl>
        </>
      );
    case "skill":
      return (
        <>
          <p className="mb-3 text-pretty">{approval.when}</p>
          <Folded text={approval.instructions} />
        </>
      );
    case "remember":
      return <p className="text-lg text-pretty">{approval.fact}</p>;
    case "plan":
      return (
        <>
          <p className="font-semibold">
            Starts {planStart(approval.start)}
            {approval.repeat && `, then ${repeats[approval.repeat]}`}
          </p>
          <p className="mt-1.5 text-pretty whitespace-pre-wrap">{approval.task}</p>
        </>
      );
    case "go_on":
      return (
        <p className="text-pretty">
          It has used about {approval.used} tokens since you last said something. You chose this
          limit in Settings. Go on, or write what it should do instead.
        </p>
      );
    case "when":
      return (
        <>
          <p className="font-semibold text-pretty">
            Each time{" "}
            {approval.from.startsWith("@")
              ? `someone at ${approval.from.slice(1)}`
              : approval.from || "anyone"}{" "}
            writes
            {approval.words && ` with the words \u201c${approval.words}\u201d`}
            {approval.condition && `, if ${approval.condition}`}
          </p>
          <p className="mt-1.5 text-pretty whitespace-pre-wrap">{approval.task}</p>
        </>
      );
    case "event":
      return (
        <>
          {approval.title && <p className="text-lg font-semibold">{approval.title}</p>}
          <p className="mt-1 text-pretty whitespace-pre-wrap">{approval.text}</p>
          {approval.note && <p className="mt-1.5 text-pretty">Note: {approval.note}</p>}
          {approval.guests.length > 0 && (
            <p className="mt-1.5 text-pretty">
              These people get an email:{" "}
              <span className="font-semibold">{approval.guests.join(", ")}</span>
            </p>
          )}
        </>
      );
    case "other":
      return (
        <>
          {approval.service && (
            <p className="mb-3 text-pretty">
              This happens in <span className="font-semibold">{approval.service}</span>, with its
              tool <span className="font-semibold">{approval.tool}</span>. It can't be undone from
              here.
            </p>
          )}
          <Values value={approval.input} />
        </>
      );
    default:
      return null;
  }
}

/** What stays after the task, and is taken for the person's own word later. */
const lasting: Approval["kind"][] = ["remember", "rule", "plan", "when", "skill"];

/** What the agent wants, with everything needed to decide. The answer is at the foot of the task. */
export function ApprovalCard({
  call,
  taskId,
  secret,
  onSecret,
  limits,
  onLimits,
  outside,
  onOpenThread,
  keys,
}: {
  call: Call;
  taskId: string;
  secret: string;
  onSecret: (secret: string) => void;
  limits: Limits;
  onLimits: (limits: Limits) => void;
  /** It has read something by a stranger in this task. */
  outside: boolean;
  onOpenThread: (id: string) => void;
  keys: boolean;
}) {
  const approval = useMemo(() => approvalOf(call), [call]);
  if (approval.kind === "send") return <Sending call={call} taskId={taskId} keys={keys} />;
  const title = (approval.kind === "question" && approval.question) || call.label;
  return (
    <>
      <CardTitle>{title}</CardTitle>
      {outside && lasting.includes(approval.kind) && (
        <p className="px-4 pb-1 text-pretty">
          <span className="font-semibold">Is this your own wish?</span> The agent has read text by
          people you don't know in this task, and it would count as yours from now on.
        </p>
      )}
      {approval.kind !== "question" && (
        <div className="sheet mt-3 rounded-lg px-4 py-3.5 shadow-sheet wide:px-5">
          {approval.kind === "agree" ? (
            <Agree approval={approval} limits={limits} onLimits={onLimits} />
          ) : (
            <Shown approval={approval} onOpenThread={onOpenThread} />
          )}
          {approval.kind === "connect" && (
            <label className="mt-4 grid gap-1.5 font-semibold">
              Key, if it needs one
              <input
                type="password"
                autoComplete="off"
                form={formOf(call)}
                className="input font-normal"
                value={secret}
                onChange={(event) => onSecret(event.target.value)}
              />
              <span className="text-sm font-normal text-pretty text-soft">
                Stored encrypted on this server. The agent never sees it.
              </span>
            </label>
          )}
        </div>
      )}
    </>
  );
}
const CardTitle = ({ children }: { children: string }) => (
  <h3 className="flare mb-2 px-4 text-[1.375rem] break-words">{children}</h3>
);
const formOf = (call: Call) => `decide-${call.id}`;

/** What yes and no mean here, in the words of what happens. */
function words(approval: Approval, sending: ReturnType<typeof useSending>): [string, string] {
  switch (approval.kind) {
    case "send": {
      const { emails, unknown } = sending;
      if (!emails.length) return ["Nothing to send", "Go on without sending"];
      if (emails.length === 1)
        return [unknown.length ? "Send it to this new address" : "Send it", "Don't send"];
      const what = `Send ${emails.length} emails`;
      return [
        unknown.length
          ? `${what}, ${plural(unknown.length, "of them to a new address", "of them to new addresses")}`
          : what,
        "Don't send",
      ];
    }
    case "mail": {
      const n = approval.mail.length;
      return approval.trash
        ? [`Move ${n === 1 ? "it" : n} to trash`, n === 1 ? "Keep it" : "Keep them"]
        : ["Do it", n === 1 ? "Leave it" : "Leave them"];
    }
    case "rule":
      return ["Turn on this rule", "No rule"];
    case "tool":
      return ["Add this tool", "Don't add it"];
    case "connect":
      return ["Connect it", "Don't connect"];
    case "skill":
      return ["Save the skill", "Don't save it"];
    case "remember":
      return ["Remember it", "Don't"];
    case "plan":
      return ["Plan it", "Don't plan it"];
    case "agree":
      return ["Go ahead with this plan", "Not like this"];
    case "go_on":
      return ["Go on", "Stop here"];
    case "when":
      return ["Turn it on", "Don't"];
    default:
      return ["Let it do this", "Don't"];
  }
}

/** A question can appear under a finger that was already pressing a key. */
const GRACE_MS = 600;

/**
 * The answer itself, always in the same place. It never takes the focus: a question can arrive
 * while someone is typing, and Enter must not say yes to it.
 */
export function Decide({
  call,
  taskId,
  secret = "",
  limits,
  place,
  keys,
  children,
}: {
  call: Call;
  taskId: string;
  /** Something to put in the same row. */
  children?: React.ReactNode;
  secret?: string;
  /** What the person made smaller before they said yes. */
  limits?: Limits;
  /** Which question this is, when several wait. */
  place?: string;
  keys: boolean;
}) {
  const { answer } = useTaskActions();
  const approval = useMemo(() => approvalOf(call), [call]);
  const sending = useSending(call);
  const arrived = useRef(Date.now());
  const say = (yes: boolean, note?: string) => {
    if (answer.isPending) return;
    const key = yes && approval.kind === "connect" && secret.trim();
    answer.mutate({
      task: taskId,
      id: call.id,
      yes,
      note,
      ...(key && { secret: key }),
      ...(yes && approval.kind === "agree" && limits && { limits }),
    });
  };
  const pressed = (run: () => void) => () => {
    if (Date.now() - arrived.current > GRACE_MS) run();
  };
  const options = approval.kind === "question" ? approval.options : null;
  const empty = approval.kind === "send" && !sending.emails.length;
  const yes = () => !empty && say(true);
  useKeys(
    !keys
      ? {}
      : options
        ? Object.fromEntries(
            options.map((option, i) => [String(i + 1), pressed(() => say(true, option))]),
          )
        : { y: pressed(yes), n: pressed(() => say(false)) },
    3,
  );
  if (options)
    return (
      <div className="mb-2 empty:hidden">
        {options.length > 0 && (
          <ul className="grid gap-0.5">
            {options.map((option, index) => (
              <li key={option}>
                <button
                  type="button"
                  disabled={answer.isPending}
                  className="flex w-full items-start gap-3 rounded-lg px-4 py-2.5 text-left hover:bg-hover active:translate-y-px disabled:opacity-60"
                  onClick={() => say(true, option)}
                >
                  <span aria-hidden="true" className="key mt-px max-wide:hidden">
                    {index + 1}
                  </span>
                  <span className="text-lg leading-snug font-semibold text-pretty">{option}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {place && <p className="px-4 pt-1 text-sm text-soft">{place}</p>}
      </div>
    );
  const [yesWords, noWords] = words(approval, sending);
  return (
    <form
      id={formOf(call)}
      className="mb-3 flex flex-wrap items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        yes();
      }}
    >
      <button
        type="submit"
        className="btn btn-go h-auto! min-h-10 px-4 py-1.5 text-left text-lg whitespace-normal pointer-coarse:min-h-11"
        aria-keyshortcuts={keys ? "Y" : undefined}
        disabled={answer.isPending || empty}
      >
        {answer.isPending ? "One moment" : yesWords}
        {keys && !answer.isPending && !empty && (
          <span aria-hidden="true" className="key max-wide:hidden">
            Y
          </span>
        )}
      </button>
      <button
        type="button"
        className="btn btn-text min-h-10 text-ink"
        aria-keyshortcuts={keys ? "N" : undefined}
        disabled={answer.isPending}
        onClick={() => say(false)}
      >
        {noWords}
        {keys && (
          <span aria-hidden="true" className="key max-wide:hidden">
            N
          </span>
        )}
      </button>
      {place && <span className="ml-auto text-sm text-soft">{place}</span>}
      {children}
    </form>
  );
}
