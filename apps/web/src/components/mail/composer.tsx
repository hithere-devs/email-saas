import {
  Eye,
  EyeSlash,
  ListBullets,
  Sparkle,
  TextB,
  TextItalic,
  Trash,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { textToHtml } from "@/lib/clean-html";
import { readStream } from "@/lib/read-stream";
import { type Person, useTRPC, useTRPCClient } from "@/lib/trpc";
import { PeopleField } from "./people-field";

export type Draft = {
  id: string;
  mailboxId: string;
  threadId: string | null;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  track: boolean;
};

type Saving = "idle" | "saving" | "saved" | "failed";

export function Composer({
  draft: initial,
  note,
  onClose,
  onSent,
  onUnsend,
}: {
  draft: Draft;
  note?: string;
  onClose: () => void;
  onSent: () => void;
  /** Reopens this message when a send is taken back. */
  onUnsend: (draft: Draft) => void;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const isReply = Boolean(initial.threadId);
  const [draft, setDraft] = useState(initial);
  const [showCc, setShowCc] = useState(initial.cc.length > 0);
  const [showBcc, setShowBcc] = useState(initial.bcc.length > 0);
  const { data: server } = useQuery(
    trpc.server.queryOptions(undefined, { staleTime: Number.POSITIVE_INFINITY }),
  );
  const [saving, setSaving] = useState<Saving>("idle");
  const latest = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const closed = useRef(false);

  const save = useCallback(() => {
    clearTimeout(timer.current);
    // Saves run one after another, so an older version never lands last.
    const run = queue.current.catch(() => {}).then(() => client.saveDraft.mutate(latest.current));
    queue.current = run;
    return run;
  }, [client]);

  const change = useCallback(
    (patch: Partial<Draft>) => {
      latest.current = { ...latest.current, ...patch };
      setDraft(latest.current);
      setSaving("saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        save().then(
          () => setSaving("saved"),
          () => setSaving("failed"),
        );
      }, 700);
    },
    [save],
  );

  // Closing early still keeps the last words typed.
  useEffect(
    () => () => {
      if (timer.current && !closed.current && latest.current !== initial)
        save()
          .catch(() => {})
          .finally(() => queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() }));
    },
    [save, initial, queryClient, trpc],
  );

  const editor = useEditor({
    immediatelyRender: false,
    autofocus: isReply ? "end" : false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false } }),
      Placeholder.configure({ placeholder: "Write your message" }),
    ],
    content: initial.html,
    editorProps: {
      attributes: {
        class: "letter min-h-32 py-3 outline-none",
        "aria-label": "Message",
        role: "textbox",
        "aria-multiline": "true",
      },
    },
    onUpdate: ({ editor }) => change({ html: editor.getHTML() }),
  });

  const send = useMutation({
    mutationFn: async () => {
      if (!latest.current.to.length) throw new Error("Add someone to send this to.");
      await save();
      return client.send.mutate({ id: initial.id });
    },
    onSuccess: () => {
      closed.current = true;
      const sent = latest.current;
      queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
      toast("Sending in 10 seconds", {
        id: `send-${sent.id}`,
        duration: 9500,
        action: {
          label: "Take it back",
          onClick: () =>
            client.unsend.mutate({ id: sent.id }).then(
              () => {
                queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
                onUnsend(sent);
              },
              () => toast("Too late, it has been sent."),
            ),
        },
      });
      onSent();
    },
  });

  const discard = async () => {
    closed.current = true;
    clearTimeout(timer.current);
    onClose();
    await queue.current.catch(() => {});
    await client.discardDraft.mutate({ id: initial.id }).catch(() => {});
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
    if (initial.threadId)
      queryClient.invalidateQueries({ queryKey: trpc.thread.queryKey({ id: initial.threadId }) });
  };

  const marks = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor?.isActive("bold") ?? false,
      italic: editor?.isActive("italic") ?? false,
      list: editor?.isActive("bulletList") ?? false,
    }),
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches the send shortcut from any field
    <div
      className="flex min-h-0 flex-col"
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (!send.isPending) send.mutate();
        } else if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="relative">
        <PeopleField
          label="To"
          people={draft.to}
          onChange={(to) => change({ to })}
          autoFocus={!isReply && !draft.to.length}
        />
        <span className="absolute top-1.5 right-0 flex">
          {!showCc && (
            <button
              type="button"
              className="button button-quiet h-8 px-2"
              onClick={() => setShowCc(true)}
            >
              Cc
            </button>
          )}
          {!showBcc && (
            <button
              type="button"
              className="button button-quiet h-8 px-2"
              onClick={() => setShowBcc(true)}
            >
              Bcc
            </button>
          )}
        </span>
      </div>
      {showCc && <PeopleField label="Cc" people={draft.cc} onChange={(cc) => change({ cc })} />}
      {showBcc && (
        <PeopleField label="Bcc" people={draft.bcc} onChange={(bcc) => change({ bcc })} />
      )}
      {!isReply && (
        <input
          aria-label="Subject"
          placeholder="Subject"
          className="h-11 border-b bg-transparent font-semibold outline-none placeholder:font-normal placeholder:text-faded"
          value={draft.subject}
          onChange={(event) => change({ subject: event.target.value })}
        />
      )}
      {note && <p className="pt-3 text-sm text-faded">{note}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <EditorContent editor={editor} />
      </div>
      {isReply && (
        <DraftWithAi
          threadId={initial.threadId as string}
          onText={(text) => editor?.commands.setContent(textToHtml(text), { emitUpdate: true })}
        />
      )}
      {send.isError && (
        <p role="alert" className="pb-2 text-sm font-medium text-stamp">
          {send.error.message}
        </p>
      )}
      {draft.track && (
        <p className="pb-2 text-sm text-faded">
          {server && !server.canTrack
            ? "This server runs on your own computer, so mail apps can't report back to it yet. Opens will show once it has a public address."
            : "You'll see when this is opened and which links are clicked. Some mail apps hide opens."}
        </p>
      )}
      <div className="flex items-center gap-1 pt-1">
        <button
          type="button"
          className="button button-ink mr-2"
          disabled={send.isPending}
          onClick={() => send.mutate()}
        >
          Send
        </button>
        <FormatButton
          label="Bold"
          active={marks?.bold}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <TextB size={17} />
        </FormatButton>
        <FormatButton
          label="Italic"
          active={marks?.italic}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <TextItalic size={17} />
        </FormatButton>
        <FormatButton
          label="Bulleted list"
          active={marks?.list}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          <ListBullets size={17} />
        </FormatButton>
        <button
          type="button"
          className={`button h-9 px-2.5 ${draft.track ? "bg-chosen" : "button-quiet"}`}
          aria-pressed={draft.track}
          onClick={() => change({ track: !draft.track })}
        >
          {draft.track ? <Eye size={17} /> : <EyeSlash size={17} />}
          <span className="hidden sm:inline">{draft.track ? "Tracking opens" : "Track opens"}</span>
        </button>
        <span className="ml-auto px-2 text-sm text-faded" aria-live="polite">
          {saving === "saved" && "Draft saved"}
          {saving === "failed" && "Draft not saved. Check your connection."}
        </span>
        <button type="button" className="icon-button" aria-label="Delete draft" onClick={discard}>
          <Trash size={17} />
        </button>
      </div>
    </div>
  );
}

function FormatButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${active ? "bg-chosen text-ink" : ""}`}
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function DraftWithAi({ threadId, onText }: { threadId: string; onText: (text: string) => void }) {
  const trpc = useTRPC();
  const { data: ai } = useQuery(
    trpc.server.queryOptions(undefined, { staleTime: Number.POSITIVE_INFINITY }),
  );
  const [instruction, setInstruction] = useState("");
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const write = useMutation({
    mutationFn: async () => {
      abort.current = new AbortController();
      let text = "";
      await readStream(
        "/api/draft",
        { threadId, instruction },
        (event) => {
          if (event.type === "error") throw new Error(event.message);
          if (event.type === "text") {
            text += event.text;
            onText(text);
          }
        },
        abort.current.signal,
      );
    },
  });
  if (!ai?.chat) return null;
  return (
    <form
      className="my-2 flex items-center gap-2 rounded-md bg-hover pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        write.mutate();
      }}
    >
      <Sparkle size={16} className="shrink-0 text-faded" />
      <input
        aria-label="Tell the AI what to say"
        className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faded"
        placeholder="Say yes, but ask for one more week"
        value={instruction}
        onChange={(event) => setInstruction(event.target.value)}
        disabled={write.isPending}
      />
      {write.isError && (
        <span role="alert" className="text-sm text-stamp">
          {write.error.message}
        </span>
      )}
      <button type="submit" className="button button-quiet" disabled={write.isPending}>
        {write.isPending ? "Writing" : "Write it"}
      </button>
    </form>
  );
}
