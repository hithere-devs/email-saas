import { Dialog } from "@base-ui/react/dialog";
import { X } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { useTRPC } from "@/lib/trpc";

const themes = [
  ["system", "Match my device"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const;
type Theme = (typeof themes)[number][0];

export function setTheme(theme: Theme) {
  if (theme === "system") {
    localStorage.removeItem("theme");
    delete document.documentElement.dataset.theme;
  } else {
    localStorage.setItem("theme", theme);
    document.documentElement.dataset.theme = theme;
  }
}

export async function signOut() {
  await authClient.signOut();
  window.location.assign("/");
}

export function Settings({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgb(10_20_45/0.45)]" />
        <Dialog.Popup className="fixed inset-x-3 top-3 z-50 mx-auto max-h-[calc(100dvh-1.5rem)] max-w-xl overflow-y-auto rounded-lg border bg-sheet p-6 shadow-lift sm:top-[8vh]">
          <div className="mb-6 flex items-center justify-between">
            <Dialog.Title className="wide text-2xl font-bold">Settings</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close settings">
              <X size={18} />
            </Dialog.Close>
          </div>
          <Contents />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Contents() {
  const trpc = useTRPC();
  const [theme, choose] = useState<Theme>("system");
  useEffect(() => {
    choose((localStorage.getItem("theme") as Theme | null) ?? "system");
  }, []);
  const { data: ai } = useQuery(trpc.server.queryOptions());
  const { data: mailboxes = [] } = useQuery(trpc.mailboxes.queryOptions());
  const remove = useMutation(
    trpc.removeMailbox.mutationOptions({ onSuccess: () => window.location.assign("/mail") }),
  );
  return (
    <div className="grid gap-8 text-sm">
      <fieldset>
        <legend className="mb-2 text-base font-semibold">Appearance</legend>
        <div className="flex flex-wrap gap-2">
          {themes.map(([id, name]) => (
            <label
              key={id}
              className="button button-line cursor-pointer has-checked:bg-ink has-checked:text-sheet has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
            >
              <input
                type="radio"
                name="theme"
                className="sr-only"
                checked={theme === id}
                onChange={() => {
                  choose(id);
                  setTheme(id);
                }}
              />
              {name}
            </label>
          ))}
        </div>
      </fieldset>

      <section>
        <h3 className="mb-2 text-base font-semibold">AI</h3>
        <p className="leading-relaxed text-faded">
          {ai?.chat
            ? `Using ${ai.chat} for drafts, sorting and questions.`
            : "No AI model is connected. Sorting uses simple rules, and drafts and questions are off."}{" "}
          {ai?.embeddings
            ? `Search by meaning uses ${ai.embeddings}.`
            : "Search matches words, not meaning, until an embedding model is set."}{" "}
          Models are set by whoever runs this server.
        </p>
      </section>

      <section>
        <h3 className="mb-2 text-base font-semibold">Mailboxes</h3>
        <ul className="divide-y rounded-md border">
          {mailboxes.map((box) => (
            <li key={box.id} className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{box.address}</span>
                {box.provider === "sample" && (
                  <span className="text-faded">Sample mail. Nothing is really sent.</span>
                )}
              </span>
              <Confirm
                label="Remove"
                question="Delete this mailbox and all its mail from here?"
                action="Delete it"
                busy={remove.isPending}
                onConfirm={() => remove.mutate({ id: box.id })}
              />
            </li>
          ))}
        </ul>
        {remove.isError && (
          <p role="alert" className="mt-2 text-stamp">
            The mailbox was not removed. Try again.
          </p>
        )}
      </section>

      <button type="button" className="button button-line justify-self-start" onClick={signOut}>
        Sign out
      </button>
    </div>
  );
}

function Confirm({
  label,
  question,
  action,
  busy,
  onConfirm,
}: {
  label: string;
  question: string;
  action: string;
  busy: boolean;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" className="button button-quiet" onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  return (
    <span className="grid justify-items-end gap-2 text-right">
      {question}
      <span className="flex gap-2">
        <button type="button" className="button button-quiet" onClick={() => setAsking(false)}>
          Keep it
        </button>
        <button
          type="button"
          className="button bg-stamp text-on-stamp"
          disabled={busy}
          onClick={onConfirm}
        >
          {action}
        </button>
      </span>
    </span>
  );
}
