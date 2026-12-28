import { X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { textToHtml } from "@/lib/clean-html";
import { dayAndTime, personName, plural, shortTime } from "@/lib/format";
import { findGap } from "@/lib/gaps";
import { withSignature } from "@/lib/signature";
import { type Person, type RulePreview, useTRPC, useTRPCClient } from "@/lib/trpc";
import { useThreadActions } from "@/lib/use-thread-actions";
import { AnswerText, type AnswerTextHandle } from "./answer-text";
import type { Proposal } from "./assistant";
import { useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { PeopleField } from "./people-field";

export type Item = {
  proposal: Proposal;
  state: "open" | "working" | "done" | "removed";
  /** What a rule would match, checked before anyone is asked to approve it. */
  preview?: RulePreview | null;
  problem?: string | null;
  result?: string;
};

/** "Mark done" becomes "Marked done" once it has happened. */
const past = (label: string) =>
  label.replace(/^(Mark|Move|Star|Snooze)\b/, (verb) =>
    verb === "Star" ? "Starred" : verb.endsWith("e") ? `${verb}d` : `${verb}ed`,
  );

/** Carries out one suggestion through the same calls the rest of the app uses. */
export function useApprove(
  changeItem: (turnId: string, itemId: string, patch: Partial<Item>) => void,
) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const act = useThreadActions();
  const { announce, handle, boxOf, scope } = useDesk();

  return useCallback(
    async (turnId: string, { proposal, preview }: Item) => {
      const set = (patch: Partial<Item>) => changeItem(turnId, proposal.id, patch);
      set({ state: "working", problem: null });
      try {
        if (proposal.kind === "change") {
          const { snoozedUntil, ...patch } = proposal.patch;
          const result = `${past(proposal.label)}: ${plural(proposal.threads.length, "conversation")}`;
          act(
            proposal.threads.map((thread) => thread.id),
            { ...patch, ...(snoozedUntil && { snoozedUntil: new Date(snoozedUntil) }) },
            result,
            () => set({ state: "open", result: undefined }),
          );
          return set({ state: "done", result });
        }
        if (proposal.kind === "rule") {
          if (!preview) return set({ state: "open" });
          const { text, fromAddress, action } = preview.rule;
          await client.saveRule.mutate({
            text,
            fromAddress,
            action,
            applyTo: preview.matches.map((match) => match.id),
            mailboxId: scope.mailboxId ?? null,
          });
          for (const key of [
            trpc.autopilot.pathKey(),
            trpc.threads.pathKey(),
            trpc.today.pathKey(),
            trpc.counts.pathKey(),
          ])
            queryClient.invalidateQueries({ queryKey: key });
          return set({ state: "done", result: `Rule saved: ${text}` });
        }
        const to = proposal.to;
        if (proposal.kind === "reply") {
          const { id, sendAt } = await client.answer.mutate({
            threadId: proposal.threadId,
            text: proposal.text,
          });
          const today = queryClient.getQueryData(trpc.today.queryKey(scope));
          const card = [...(today?.decisions ?? []), ...(today?.followUps ?? [])].find(
            (c) => c.id === proposal.threadId,
          );
          if (card) handle(card, "answered");
          announce({ id, to, sendAt });
        } else {
          const id = crypto.randomUUID();
          await client.saveDraft.mutate({
            id,
            mailboxId: proposal.mailboxId,
            threadId: null,
            to,
            cc: [],
            bcc: [],
            subject: proposal.subject,
            html: withSignature(textToHtml(proposal.text), boxOf(proposal.mailboxId).signature),
            track: false,
          });
          const { sendAt } = await client.send.mutate({ id });
          announce({ id, to, sendAt });
        }
        set({ state: "done", result: `Approved, on its way to ${to.map(personName).join(", ")}` });
      } catch (error) {
        set({ state: "open", problem: (error as Error).message });
      }
    },
    [act, announce, boxOf, changeItem, client, handle, queryClient, scope, trpc],
  );
}

type CardProps = {
  item: Item;
  onChange: (patch: Partial<Item>) => void;
  onApprove: () => void;
  onOpenThread: (id: string) => void;
};

/** One thing the assistant wants to do. It shows all of it, and nothing happens until you say so. */
export function ProposalCard(props: CardProps) {
  const { item, onChange } = props;
  if (item.state === "removed")
    return (
      <p className="flex items-center gap-3 px-4 text-soft">
        Not doing this.
        <button type="button" className="link" onClick={() => onChange({ state: "open" })}>
          Bring it back
        </button>
      </p>
    );
  if (item.state === "done") return <p className="px-4 font-medium">{item.result}</p>;
  return (
    <div className="sheet arrive rounded-lg p-4 shadow-sheet">
      <Body {...props} />
      {item.problem && (
        <p role="alert" className="mt-3 text-sm font-medium text-ember">
          {item.problem}
        </p>
      )}
    </div>
  );
}

function Body({ item, onChange, onApprove, onOpenThread }: CardProps) {
  const { proposal } = item;
  const busy = item.state === "working";
  const edit = (patch: Partial<Proposal>) =>
    onChange({ proposal: { ...proposal, ...patch } as Proposal });
  const remove = () => onChange({ state: "removed" });

  if (proposal.kind === "change") {
    const { threads, patch, label } = proposal;
    return (
      <>
        <h4 className="text-lg font-semibold">
          {label}: {plural(threads.length, "conversation")}
        </h4>
        <p className="mt-0.5 text-soft">
          {patch.snoozedUntil && `Comes back ${dayAndTime(new Date(patch.snoozedUntil))}. `}
          {proposal.reason}
        </p>
        <ul className="-mx-2 mt-2.5 max-h-72 overflow-y-auto">
          {threads.map((thread) => (
            <li key={thread.id} className="flex items-center rounded-md hover:bg-hover">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-2 py-1.5 text-left"
                onClick={() => onOpenThread(thread.id)}
              >
                <span className="truncate font-medium">{thread.subject}</span>
                <span className="shrink-0 text-sm text-soft">{thread.from}</span>
                <MailboxTag id={thread.mailboxId} className="ml-auto" />
              </button>
              <button
                type="button"
                className="btn-icon hover:bg-line!"
                aria-label={`Leave ${thread.subject} out`}
                title="Leave this one out"
                onClick={() => edit({ threads: threads.filter((t) => t.id !== thread.id) })}
              >
                <X size={13} weight="bold" />
              </button>
            </li>
          ))}
        </ul>
        <Buttons
          approve={`${label}${threads.length > 1 ? ` (${threads.length})` : ""}`}
          disabled={!threads.length}
          busy={busy}
          onApprove={onApprove}
          onRemove={remove}
        />
      </>
    );
  }
  if (proposal.kind === "rule")
    return <RuleBody item={item} onChange={onChange} onApprove={onApprove} />;
  return (
    <LetterBody
      proposal={proposal}
      busy={busy}
      onEdit={edit}
      onApprove={onApprove}
      onRemove={remove}
    />
  );
}

function LetterBody({
  proposal,
  busy,
  onEdit,
  onApprove,
  onRemove,
}: {
  proposal: Extract<Proposal, { kind: "reply" | "message" }>;
  busy: boolean;
  onEdit: (patch: { to?: Person[]; subject?: string; text?: string; known?: boolean }) => void;
  onApprove: () => void;
  onRemove: () => void;
}) {
  const text = useRef<AnswerTextHandle>(null);
  const { boxOf } = useDesk();
  const signature = boxOf(proposal.mailboxId).signature.trim();
  const isReply = proposal.kind === "reply";
  const unknown = proposal.kind === "message" && !proposal.known;
  const gap = findGap(proposal.text);
  const address = ({ name, address }: Person) => (name ? `${name} <${address}>` : address);
  const send = () => {
    if (!text.current?.fillGap() && proposal.to.length && !busy) onApprove();
  };
  return (
    <>
      <h4 className="text-lg font-semibold">
        {isReply ? `Reply in "${proposal.subject}"` : "New message"}
        <MailboxTag id={proposal.mailboxId} className="ml-2" />
      </h4>
      {isReply ? (
        <p className="mt-0.5 break-words text-soft">
          To {proposal.to.map(address).join(", ")}
          {proposal.cc.length > 0 && <>, copy to {proposal.cc.map(address).join(", ")}</>}
        </p>
      ) : (
        <div className="-mx-4 mt-2 border-t">
          <PeopleField
            label="To"
            people={proposal.to}
            // Replacing every suggested address with your own is a check in itself.
            onChange={(to) =>
              onEdit({
                to,
                known: proposal.known || to.every((p) => !proposal.to.includes(p)),
              })
            }
          />
          <input
            aria-label="Subject"
            className="h-10 w-full border-b bg-transparent px-4 font-semibold outline-none"
            value={proposal.subject}
            onChange={(event) => onEdit({ subject: event.target.value })}
          />
        </div>
      )}
      {unknown && (
        <p role="alert" className="mt-3 font-medium text-ember">
          {proposal.to.length > 1 ? "Someone here has" : "This address has"} never written to you.
          Check {proposal.to.map((p) => p.address).join(", ")} before you send it.
        </p>
      )}
      <div className="mt-3">
        <AnswerText
          ref={text}
          label="Message"
          value={proposal.text}
          readOnly={busy}
          onChange={(value) => onEdit({ text: value })}
          onSend={send}
        />
        {signature && (
          <p className="letter mt-3 whitespace-pre-wrap text-soft">
            <span className="sr-only">Your signature, added when this is sent: </span>
            {signature}
          </p>
        )}
      </div>
      <Buttons
        approve={
          gap
            ? "Fill in the gap"
            : unknown
              ? "Send to a new address"
              : `Send to ${proposal.to[0] ? personName(proposal.to[0]) : "no one"}${proposal.to.length > 1 ? ` and ${proposal.to.length - 1} more` : ""}`
        }
        refuse="Don't send"
        disabled={!proposal.to.length || !proposal.text.trim()}
        busy={busy}
        onApprove={send}
        onRemove={onRemove}
      />
    </>
  );
}

function RuleBody({
  item,
  onChange,
  onApprove,
}: Pick<CardProps, "item" | "onChange" | "onApprove">) {
  const client = useTRPCClient();
  const { only, boxes, scope } = useDesk();
  const text = item.proposal.kind === "rule" ? item.proposal.text : "";
  const checked = useRef<string | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const check = useCallback(
    async (wanted: string) => {
      if (checked.current === wanted || wanted.trim().length < 3) return;
      checked.current = wanted;
      change.current({ preview: null, problem: null });
      try {
        const preview = await client.previewRule.mutate({ text: wanted, ...scope });
        if (checked.current === wanted) change.current({ preview });
      } catch (error) {
        if (checked.current === wanted)
          change.current({ preview: null, problem: (error as Error).message });
      }
    },
    [client, scope],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: checks the first wording once
  useEffect(() => {
    if (!item.preview) check(text);
  }, []);
  const { preview } = item;
  return (
    <>
      <h4 className="text-lg font-semibold">New rule for mail from now on</h4>
      {boxes.length > 1 && (
        <p className="mt-0.5 text-soft">
          {only ? `Only for ${only.label}` : "For all your mailboxes"}
        </p>
      )}
      <textarea
        aria-label="The rule in your words"
        rows={1}
        maxLength={300}
        className="input field-sizing-content mt-2.5 block resize-none leading-snug"
        value={text}
        onChange={(event) =>
          onChange({
            proposal: { ...item.proposal, kind: "rule", text: event.target.value },
            preview: null,
          })
        }
        onBlur={() => check(text)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          check(text);
        }}
      />
      {preview ? (
        <RuleMatches preview={preview} />
      ) : (
        !item.problem && <p className="mt-3 text-soft">Checking what it matches</p>
      )}
      <Buttons
        approve={
          preview?.matches.length
            ? `Save rule and apply it to ${preview.matches.length} now`
            : "Save rule"
        }
        disabled={!preview}
        busy={item.state === "working"}
        onApprove={onApprove}
        onRemove={() => onChange({ state: "removed" })}
      />
    </>
  );
}

export function RuleMatches({ preview }: { preview: RulePreview }) {
  const { rule, matches } = preview;
  return (
    <div className="mt-3">
      <p>
        <span className="font-semibold">{rule.actionLabel}</span>
        <span className="text-soft">
          {rule.fromAddress ? ` for mail from ${rule.fromAddress}. ` : " for mail that fits. "}
          {matches.length
            ? `It matches ${plural(matches.length, "conversation")} you have now:`
            : "It matches nothing in your inbox now."}
        </span>
      </p>
      {matches.length > 0 && (
        <ul className="mt-1.5 max-h-52 overflow-y-auto">
          {matches.map((match) => (
            <li key={match.id} className="flex items-baseline gap-2 py-1">
              <span className="truncate font-medium">{match.subject}</span>
              <span className="shrink-0 text-sm text-soft">
                {match.people[0] ? personName(match.people[0]) : ""}
              </span>
              <span className="ml-auto shrink-0 text-sm text-soft">
                {shortTime(match.lastMessageAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Buttons({
  approve,
  refuse = "Leave it",
  disabled,
  busy,
  onApprove,
  onRemove,
}: {
  approve: string;
  refuse?: string;
  disabled: boolean;
  busy: boolean;
  onApprove: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="mt-4 flex flex-wrap gap-1">
      <button
        type="button"
        className="btn btn-go px-4"
        disabled={disabled || busy}
        onClick={onApprove}
      >
        {busy ? "Working" : approve}
      </button>
      <button type="button" className="btn btn-text" disabled={busy} onClick={onRemove}>
        {refuse}
      </button>
    </div>
  );
}
