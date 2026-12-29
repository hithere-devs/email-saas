import { Menu } from "@base-ui/react/menu";
import { TextAa, Trash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { textToHtml } from "@/lib/clean-html";
import { plural } from "@/lib/format";
import { go } from "@/lib/routes";
import { blanks, fillIn } from "@/lib/saved-texts";
import { type Person, useTRPC, useTRPCClient } from "@/lib/trpc";
import { Title } from "./agent-settings";

/** The words of a saved text, without its marks. */
const plainOf = (html: string) =>
  new DOMParser()
    .parseFromString(
      html.replace(/<br\s*\/?>|<\/li>/gi, "$&\n").replace(/<\/(p|div|ul|ol)>/gi, "$&\n\n"),
      "text/html",
    )
    .body.textContent?.replace(/\n{3,}/g, "\n\n")
    .trim() ?? "";

export function useSavedTexts() {
  const trpc = useTRPC();
  return useQuery(trpc.savedTexts.queryOptions(undefined, { staleTime: 60_000 }));
}

/** Puts a saved text where the cursor is, or saves what is there for next time. */
export function SavedTextMenu({
  to,
  me,
  current,
  onInsert,
}: {
  to?: Person;
  /** The name of the person who writes. */
  me: string;
  /** What is written now, to save it. Empty when there is nothing yet. */
  current: { html: string; subject: string } | null;
  onInsert: (text: { html: string; text: string; subject: string }) => void;
}) {
  const client = useTRPCClient();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data = [] } = useSavedTexts();
  const [naming, setNaming] = useState(false);
  const save = useMutation({
    mutationFn: (name: string) => client.saveText.mutate({ name, ...(current ?? { html: "" }) }),
    onSuccess: () => {
      setNaming(false);
      toast("Saved. It is in this menu from now on.");
      queryClient.invalidateQueries({ queryKey: trpc.savedTexts.pathKey() });
    },
    onError: (error) => toast(error.message),
  });
  if (naming)
    return (
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const name = String(new FormData(event.currentTarget).get("name")).trim();
          if (name) save.mutate(name);
        }}
      >
        <input
          name="name"
          aria-label="Name of this text"
          placeholder="Name of this text"
          maxLength={80}
          // biome-ignore lint/a11y/noAutofocus: it was asked for a moment ago
          autoFocus
          className="input h-9! w-44!"
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") setNaming(false);
          }}
        />
        <button type="submit" className="btn btn-go" disabled={save.isPending}>
          Save
        </button>
      </form>
    );
  return (
    <Menu.Root>
      <Menu.Trigger className="btn-icon" aria-label="Saved texts" title="Saved texts">
        <TextAa size={17} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="start" collisionPadding={12} className="z-50">
          <Menu.Popup className="popup max-h-[min(60vh,var(--available-height))] w-72 overflow-y-auto">
            {data.map((saved) => (
              <Menu.Item
                key={saved.id}
                className="popup-item"
                onClick={() => {
                  const html = fillIn(saved.html, to, me);
                  onInsert({ html, text: plainOf(html), subject: fillIn(saved.subject, to, me) });
                  client.usedText.mutate({ id: saved.id }).catch(() => {});
                }}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{saved.name}</span>
                  <span className="block truncate text-sm text-soft">{plainOf(saved.html)}</span>
                </span>
              </Menu.Item>
            ))}
            {!data.length && (
              <p className="px-2.5 py-1.5 text-pretty text-soft">
                Texts you write again and again can live here. Write one, then save it.
              </p>
            )}
            <Menu.Separator className="my-1 border-t" />
            {current && (
              <Menu.Item className="popup-item" onClick={() => setNaming(true)}>
                Save what I wrote here
              </Menu.Item>
            )}
            <Menu.Item className="popup-item" onClick={() => go("settings", "texts")}>
              Change saved texts
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

type Saved = NonNullable<ReturnType<typeof useSavedTexts>["data"]>[number];

/** Its page in the settings: every saved text, and room for a new one. */
export function SavedTextsPage() {
  const { data, isPending } = useSavedTexts();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <Title text="Write something once and use it again. The button with the letters, under every message, puts it in.">
        Saved texts
      </Title>
      {!isPending && !data?.length && !adding && (
        <p className="mb-5 max-w-[62ch] text-pretty text-soft">
          You have none yet. Good ones to start with: your address, how to book a meeting with you,
          or the answer you give every week.
        </p>
      )}
      <ul className="border-t empty:border-0">
        {data?.map((saved) => (
          <li key={saved.id} className="border-b">
            {open === saved.id ? (
              <TextForm saved={saved} onDone={() => setOpen(null)} />
            ) : (
              <button
                type="button"
                className="-mx-3 grid w-[calc(100%+1.5rem)] gap-0.5 rounded-md px-3 py-3.5 text-left hover:bg-hover"
                onClick={() => setOpen(saved.id)}
              >
                <span className="flex items-baseline gap-3">
                  <span className="min-w-0 truncate text-lg font-semibold">{saved.name}</span>
                  <span className="ml-auto shrink-0 text-sm text-soft">
                    {saved.uses ? `Used ${plural(saved.uses, "time")}` : "Not used yet"}
                  </span>
                </span>
                <span className="truncate text-soft">{plainOf(saved.html)}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {adding ? (
        <TextForm onDone={() => setAdding(false)} />
      ) : (
        <button type="button" className="btn btn-line mt-5" onClick={() => setAdding(true)}>
          Write a new one
        </button>
      )}
    </>
  );
}

function TextForm({ saved, onDone }: { saved?: Saved; onDone: () => void }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [text, setText] = useState(saved ? plainOf(saved.html) : "");
  const [name, setName] = useState(saved?.name ?? "");
  const [subject, setSubject] = useState(saved?.subject ?? "");
  const settled = {
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: trpc.savedTexts.pathKey() });
      onDone();
    },
    onError: (error: { message: string }) => void toast(error.message),
  };
  const save = useMutation(trpc.saveText.mutationOptions(settled));
  const remove = useMutation(trpc.removeText.mutationOptions(settled));
  return (
    <form
      className="grid gap-3.5 py-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ id: saved?.id, name, subject, html: textToHtml(text) });
      }}
    >
      <label className="grid gap-1.5 font-semibold">
        Name
        <input
          className="input max-w-[24rem] font-normal"
          required
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="grid gap-1.5 font-semibold">
        Text
        <textarea
          className="input field-sizing-content min-h-32 resize-none leading-normal font-normal"
          required
          maxLength={20_000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <p className="text-soft">
        Filled in when you use it:{" "}
        {blanks.map(([blank, what], i) => (
          <span key={blank}>
            {i > 0 && ", "}
            <button
              type="button"
              className="link"
              title={`${what}. Adds it at the end.`}
              onClick={() => setText((t) => `${t}${t && !/\s$/.test(t) ? " " : ""}${blank}`)}
            >
              {blank}
            </button>
          </span>
        ))}
        .
      </p>
      <label className="grid gap-1.5 font-semibold">
        Subject, for new mail
        <input
          className="input max-w-[24rem] font-normal"
          maxLength={500}
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
        />
      </label>
      <div className="flex gap-1">
        <button
          type="submit"
          className="btn btn-go"
          disabled={save.isPending || !name.trim() || !text.trim()}
        >
          Save
        </button>
        <button type="button" className="btn btn-text" onClick={onDone}>
          Cancel
        </button>
        {saved && (
          <button
            type="button"
            className="btn btn-text ml-auto"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ id: saved.id })}
          >
            <Trash size={15} aria-hidden="true" /> Delete it
          </button>
        )}
      </div>
    </form>
  );
}
