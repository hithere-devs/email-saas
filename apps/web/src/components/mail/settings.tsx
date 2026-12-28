import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { recently } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { ConnectGmail } from "../connect-gmail";
import { useDesk } from "./desk";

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

/** A panel on your side, with its heading and a way out. */
export function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  const { close } = useDesk();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      aria-label={title}
      className="min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-10 wide:px-10 wide:pt-3"
    >
      <div className="mb-6 flex items-center justify-between">
        <h2 ref={heading} tabIndex={-1} className="flare text-2xl outline-none">
          {title}
        </h2>
        <button type="button" className="btn btn-text -mr-2 px-2" onClick={close}>
          Close{" "}
          <span aria-hidden="true" className="key max-wide:hidden">
            Esc
          </span>
        </button>
      </div>
      {children}
    </section>
  );
}

export function Settings() {
  const trpc = useTRPC();
  const { close } = useDesk();
  const [theme, choose] = useState<Theme>(
    () => (localStorage.getItem("theme") as Theme | null) ?? "system",
  );
  const { data: ai } = useQuery(trpc.server.queryOptions());
  const { data: welcome } = useQuery(trpc.welcome.queryOptions());
  const { data: mailboxes = [] } = useQuery(trpc.mailboxes.queryOptions());
  const remove = useMutation(
    trpc.removeMailbox.mutationOptions({ onSuccess: () => window.location.assign("/mail") }),
  );
  return (
    <Panel title="Settings">
      <div className="grid gap-8">
        <fieldset>
          <legend className="mb-2 text-lg font-semibold">Appearance</legend>
          <div className="flex flex-wrap gap-1.5">
            {themes.map(([id, name]) => (
              <label
                key={id}
                className="btn btn-line cursor-pointer has-checked:bg-go has-checked:text-on-go has-checked:shadow-none has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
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
          <h3 className="mb-1 text-lg font-semibold">AI</h3>
          <p className="text-pretty text-soft">
            {ai?.chat
              ? `${ai.chat} reads, sorts and writes for you.`
              : "No AI model is connected. Sorting uses simple rules, and answers and the assistant are off."}{" "}
            {ai?.embeddings
              ? `Search by meaning uses ${ai.embeddings}.`
              : "Search matches words, not meaning, until an embedding model is set."}{" "}
            Models are set by whoever runs this server.
          </p>
          <button
            type="button"
            className="link mt-2"
            onClick={() => {
              close();
              go("autopilot");
            }}
          >
            Rules, follow-ups and how you write
          </button>
        </section>

        <section>
          <h3 className="mb-1 text-lg font-semibold">Mailboxes</h3>
          <ul className="divide-y border-y">
            {mailboxes.map((box) => (
              <li key={box.id} className="flex flex-wrap items-center gap-x-3 gap-y-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{box.address}</span>
                  {box.provider === "sample" && (
                    <span className="text-sm text-soft">Sample mail. Nothing is really sent.</span>
                  )}
                  {box.provider === "gmail" && (
                    <span className="text-sm text-soft">
                      {box.syncState === "reconnect"
                        ? "Gmail access has ended"
                        : box.syncState === "importing"
                          ? `Bringing in older mail, ${box.importedThreads.toLocaleString()} so far`
                          : box.syncedAt
                            ? `Up to date, checked ${recently(box.syncedAt)}`
                            : "Connected"}
                    </span>
                  )}
                </span>
                <Confirm
                  label={box.provider === "gmail" ? "Disconnect" : "Remove"}
                  question={
                    box.provider === "gmail"
                      ? "Remove this mail from here and end the access? Your mail in Gmail stays."
                      : "Delete this mailbox and all its mail from here?"
                  }
                  action={box.provider === "gmail" ? "Disconnect it" : "Delete it"}
                  busy={remove.isPending}
                  onConfirm={() => remove.mutate({ id: box.id })}
                />
                {box.provider === "gmail" && <WhenDone id={box.id} archive={box.archiveOnDone} />}
              </li>
            ))}
          </ul>
          {welcome?.google && !mailboxes.some((box) => box.provider === "gmail") && (
            <div className="mt-3 grid justify-items-start gap-2">
              <ConnectGmail>Connect Gmail</ConnectGmail>
              <p className="text-sm text-soft">Your real mail takes the place of the sample.</p>
            </div>
          )}
          {remove.isError && (
            <p role="alert" className="mt-2 font-medium text-ember">
              The mailbox was not removed. Try again.
            </p>
          )}
        </section>

        <button type="button" className="btn btn-line justify-self-start" onClick={signOut}>
          Sign out
        </button>
      </div>
    </Panel>
  );
}

const whenDone = [
  [false, "Keep it in the inbox, marked read"],
  [true, "Archive it"],
] as const;

/** What marking mail done does in Gmail. */
function WhenDone({ id, archive }: { id: string; archive: boolean }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const change = useMutation(
    trpc.updateMailbox.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.mailboxes.pathKey() }),
    }),
  );
  const chosen = change.isPending ? change.variables.archiveOnDone : archive;
  return (
    <fieldset className="w-full">
      <legend className="mb-1.5">When I mark mail done, in Gmail:</legend>
      <div className="grid justify-items-start gap-1.5">
        {whenDone.map(([value, name]) => (
          <label key={name} className="flex cursor-pointer items-center gap-2.5">
            <input
              type="radio"
              name={`done-${id}`}
              className="size-4 accent-go"
              checked={chosen === value}
              onChange={() => change.mutate({ id, archiveOnDone: value })}
            />
            {name}
          </label>
        ))}
      </div>
      {change.isError && (
        <p role="alert" className="mt-2 font-medium text-ember">
          That was not saved. Try again.
        </p>
      )}
    </fieldset>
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
      <button type="button" className="btn btn-text -mr-3" onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  return (
    <span className="grid max-w-[14rem] justify-items-end gap-2 text-right">
      <span className="font-medium text-pretty text-ember">{question}</span>
      <span className="flex gap-1">
        <button type="button" className="btn btn-text" onClick={() => setAsking(false)}>
          Keep it
        </button>
        <button type="button" className="btn btn-go" disabled={busy} onClick={onConfirm}>
          {action}
        </button>
      </span>
    </span>
  );
}
