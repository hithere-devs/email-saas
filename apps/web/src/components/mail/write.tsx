import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { textToHtml } from "@/lib/clean-html";
import { withSignature } from "@/lib/signature";
import { useTRPC } from "@/lib/trpc";
import { Composer, type Draft } from "./composer";
import { useDesk } from "./desk";
import { Mic } from "./mic";

/** A new message. Describe it in a line, or write it yourself. Also for changing one of a task. */
export function Write({ draft: initial, edit }: { draft: Draft; edit?: boolean }) {
  const trpc = useTRPC();
  const { ai, close, boxOf } = useDesk();
  const [draft, setDraft] = useState(initial);
  const [line, setLine] = useState("");
  const [sender, setSender] = useState(initial.mailboxId);
  const fill = useMutation(
    trpc.composeWithAi.mutationOptions({
      onSuccess: ({ to, subject, text }) => {
        // A fresh editor takes the new words. The earlier draft stays in Drafts if it had any.
        setDraft({
          ...draft,
          mailboxId: sender,
          id: crypto.randomUUID(),
          to,
          subject,
          html: withSignature(textToHtml(text), boxOf(sender).signature),
          written: text,
        });
      },
    }),
  );
  return (
    <section
      aria-label={edit ? "Change this email" : "New message"}
      className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-1 pb-4 wide:px-6 wide:pt-3"
    >
      <div className="flex items-center justify-between pl-4">
        <h2 className="flare text-2xl">{edit ? "Change this email" : "New message"}</h2>
        <button type="button" className="btn btn-text px-2" onClick={close}>
          {edit ? "Back" : "Close"}{" "}
          <span aria-hidden="true" className="key max-wide:hidden">
            Esc
          </span>
        </button>
      </div>
      {ai && !edit && (
        <form
          // On a phone, whoever is writing the letter needs the room more than this line does.
          className="grid gap-1 max-wide:in-data-typing:not-focus-within:hidden"
          onSubmit={(event) => {
            event.preventDefault();
            if (line.trim().length > 2) fill.mutate({ instruction: line, mailboxId: sender });
          }}
        >
          <span className="flex items-center gap-2 rounded-lg border border-soft pr-1 pl-4 focus-within:outline-2 focus-within:outline-ink">
            <input
              aria-label="Describe the message in one line"
              className="h-11 min-w-0 flex-1 bg-transparent text-lg outline-none"
              placeholder="In one line: ask Omar for the ad numbers by Friday"
              value={line}
              disabled={fill.isPending}
              // biome-ignore lint/a11y/noAutofocus: one line here fills in everything below
              autoFocus={!initial.html && !initial.to.length}
              onChange={(event) => setLine(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                close();
              }}
            />
            <Mic value={line} onChange={setLine} />
            <button
              type="submit"
              className="btn btn-go"
              disabled={fill.isPending || line.trim().length < 3}
            >
              {fill.isPending ? "Writing" : "Write it"}
            </button>
          </span>
          {fill.isError && (
            <p role="alert" className="px-4 text-sm font-medium text-ember">
              {fill.error.message}
            </p>
          )}
        </form>
      )}
      <Composer
        key={draft.id}
        draft={draft}
        onClose={close}
        onSent={close}
        fresh={draft !== initial}
        focusTo={!ai && !edit}
        saveOnly={edit}
        onSender={setSender}
      />
    </section>
  );
}
