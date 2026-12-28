import { Eye, EyeSlash, ListBullets, TextB, TextItalic, Trash } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Placeholder from "@tiptap/extension-placeholder";
import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useRef, useState } from "react";
import { findGap } from "@/lib/gaps";
import { type Person, useTRPC, useTRPCClient } from "@/lib/trpc";
import { TrackNote } from "./answer";
import { useDesk } from "./desk";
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

/** Selects the first [gap] so typing replaces it. */
function selectGap(editor: Editor) {
  let found: { from: number; to: number } | null = null;
  editor.state.doc.descendants((node, position) => {
    const gap = !found && node.isText && findGap(node.text ?? "");
    if (gap) found = { from: position + gap.start, to: position + gap.end };
  });
  if (found) editor.chain().focus().setTextSelection(found).scrollIntoView().run();
  return Boolean(found);
}

export function Composer({
  draft: initial,
  fresh,
  focusTo,
  onClose,
  onSent,
}: {
  draft: Draft;
  /** Written for the user a moment ago and not saved yet. */
  fresh?: boolean;
  focusTo?: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const { canTrack, announce } = useDesk();
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const isReply = Boolean(initial.threadId);
  const [draft, setDraft] = useState(initial);
  const [showCc, setShowCc] = useState(initial.cc.length > 0);
  const [showBcc, setShowBcc] = useState(initial.bcc.length > 0);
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

  useEffect(() => {
    if (fresh) change({});
  }, [fresh, change]);

  // Closing early still keeps the last words typed.
  useEffect(
    () => () => {
      if (timer.current && !closed.current && latest.current !== initial)
        save()
          .catch(() => {})
          .finally(() => {
            queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
            if (initial.threadId)
              queryClient.invalidateQueries({
                queryKey: trpc.thread.queryKey({ id: initial.threadId }),
              });
          });
    },
    [save, initial, queryClient, trpc],
  );

  const editor = useEditor({
    immediatelyRender: false,
    autofocus: isReply || fresh ? "end" : false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false } }),
      Placeholder.configure({ placeholder: "Write your message" }),
    ],
    content: initial.html,
    editorProps: {
      attributes: {
        class: "letter min-h-40 px-4 py-3 outline-none",
        "aria-label": "Message",
        role: "textbox",
        "aria-multiline": "true",
      },
    },
    onCreate: ({ editor }) => {
      if (isReply || fresh) selectGap(editor);
    },
    onUpdate: ({ editor }) => change({ html: editor.getHTML() }),
  });

  const send = useMutation({
    mutationFn: async () => {
      if (!latest.current.to.length) throw new Error("Add someone to send this to.");
      if (editor && selectGap(editor)) throw new Error("Fill in the gap before you send this.");
      await save();
      return client.send.mutate({ id: initial.id });
    },
    onSuccess: () => {
      closed.current = true;
      announce({ id: initial.id, to: latest.current.to });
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
      className="sheet flex min-h-0 flex-col rounded-lg shadow-sheet"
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
          autoFocus={focusTo && !initial.to.length}
        />
        <span className="absolute top-0 right-2 flex h-11 items-center">
          {!showCc && (
            <button
              type="button"
              className="btn btn-text h-8! px-2"
              onClick={() => setShowCc(true)}
            >
              Cc
            </button>
          )}
          {!showBcc && (
            <button
              type="button"
              className="btn btn-text h-8! px-2"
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
          className="h-11 shrink-0 border-b bg-transparent px-4 text-lg font-semibold outline-none placeholder:font-normal"
          value={draft.subject}
          onChange={(event) => change({ subject: event.target.value })}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <EditorContent editor={editor} />
      </div>
      <div className="border-t px-3 pt-2.5 pb-2.5">
        {send.isError && (
          <p role="alert" className="px-1 pb-2 text-sm font-medium text-ember">
            {send.error.message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-0.5">
          <button
            type="button"
            className="btn btn-go mr-1.5 px-4"
            disabled={send.isPending}
            onClick={() => send.mutate()}
          >
            Send{" "}
            <span aria-hidden="true" className="key opacity-80 max-wide:hidden">
              ⌘ Enter
            </span>
          </button>
          <FormatButton
            label="Bold"
            active={marks?.bold}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <TextB size={16} />
          </FormatButton>
          <FormatButton
            label="Italic"
            active={marks?.italic}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <TextItalic size={16} />
          </FormatButton>
          <FormatButton
            label="Bulleted list"
            active={marks?.list}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            <ListBullets size={16} />
          </FormatButton>
          <button
            type="button"
            className="btn btn-text px-2"
            aria-pressed={draft.track}
            onClick={() => change({ track: !draft.track })}
          >
            {draft.track ? <Eye size={16} /> : <EyeSlash size={16} />}
            <span className="max-wide:sr-only">
              {draft.track ? "Tracking opens" : "Track opens"}
            </span>
          </button>
          <button
            type="button"
            className="btn-icon ml-auto"
            aria-label="Delete this draft"
            title="Delete this draft"
            onClick={discard}
          >
            <Trash size={16} />
          </button>
        </div>
        {draft.track && <TrackNote canTrack={canTrack} />}
        <p className="min-h-5 px-1 pt-1.5 text-sm text-soft" aria-live="polite">
          {saving === "saved" && "Draft saved"}
          {saving === "failed" && "Draft not saved. Check your connection."}
        </p>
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
      className="btn-icon"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
