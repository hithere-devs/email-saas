import { Eye, EyeSlash, ListBullets, TextB, TextItalic, Trash } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Placeholder from "@tiptap/extension-placeholder";
import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { textToHtml } from "@/lib/clean-html";
import { findGap } from "@/lib/gaps";
import { isUnwritten, swapSignature } from "@/lib/signature";
import { sayHeld, useClash } from "@/lib/team";
import { type MailFile, type Person, useTRPC, useTRPCClient } from "@/lib/trpc";
import { useOfferCheck } from "../features/calendar/hooks";
import { OfferTimes } from "../features/calendar/offer";
import { DraftFollowUp } from "../features/followups/picker";
import { DraftAdvice } from "../features/health/draft-advice";
import { ClashNote } from "../features/team/clash";
import { TrackNote } from "./answer";
import { AttachButton, FileDrop, FileList, useAttachments } from "./attachments";
import { useDesk } from "./desk";
import { MailboxSelect } from "./mailbox";
import { PeopleField } from "./people-field";
import { SavedTextMenu } from "./saved-texts";
import { SendButton } from "./send-button";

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
  files: MailFile[];
  /** What the AI wrote, so it can learn from what is changed. */
  written?: string | null;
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
  saveOnly,
  onSender,
  onClose,
  onSent,
}: {
  draft: Draft;
  /** Written for the user a moment ago and not saved yet. */
  fresh?: boolean;
  focusTo?: boolean;
  /** Something else sends it later, so here it is only saved. */
  saveOnly?: boolean;
  onSender?: (mailboxId: string) => void;
  onClose: () => void;
  onSent: () => void;
}) {
  const { canTrack, announce, boxes, boxOf } = useDesk();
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

  const { check, ...clash } = useClash(initial.threadId, boxOf(initial.mailboxId).shared);
  const refreshDrafts = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: trpc.outgoing.pathKey() });
    queryClient.invalidateQueries({ queryKey: trpc.draft.pathKey() });
  }, [queryClient, trpc]);
  const save = useCallback(() => {
    clearTimeout(timer.current);
    // Saves run one after another, so an older version never lands last.
    const run = queue.current
      .catch(() => {})
      .then(() => {
        const { files, written, ...letter } = latest.current;
        return client.saveDraft.mutate({
          ...letter,
          ...(written && { written }),
          fileIds: files.map((file) => file.id),
        });
      });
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

  const signatureOf = useRef((id: string) => boxOf(id).signature);
  signatureOf.current = (id) => boxOf(id).signature;
  // Closing early still keeps the last words typed.
  useEffect(
    () => () => {
      if (!timer.current || closed.current || latest.current === initial) return;
      const { html, to, subject, files, mailboxId, id } = latest.current;
      const empty =
        !files.length &&
        isUnwritten(html, signatureOf.current(mailboxId)) &&
        (isReply || (!to.length && !subject.trim()));
      clearTimeout(timer.current);
      // A letter that was opened but never written does not have to be kept.
      (empty
        ? queue.current.catch(() => {}).then(() => client.discardDraft.mutate({ id }))
        : save()
      )
        .catch(() => {})
        .finally(() => {
          refreshDrafts();
          if (initial.threadId)
            queryClient.invalidateQueries({
              queryKey: trpc.thread.queryKey({ id: initial.threadId }),
            });
        });
    },
    [save, initial, isReply, client, queryClient, trpc, refreshDrafts],
  );

  const editor = useEditor({
    immediatelyRender: false,
    // With a signature the letter ends above it, so typing starts at the top.
    autofocus:
      isReply || fresh ? (boxOf(initial.mailboxId).signature.trim() ? "start" : "end") : false,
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

  const offers = useOfferCheck({ threadId: initial.threadId ?? undefined, draftId: initial.id });
  const attachments = useAttachments(initial.files, (files) => change({ files }));

  /** Another sender brings its own signature along. */
  const changeSender = (mailboxId: string | null) => {
    if (!mailboxId || mailboxId === draft.mailboxId || !editor) return;
    const before = editor.getHTML();
    const html = swapSignature(
      before,
      boxOf(draft.mailboxId).signature,
      boxOf(mailboxId).signature,
    );
    if (html !== before) editor.commands.setContent(html, { emitUpdate: false });
    change({ mailboxId, html });
    onSender?.(mailboxId);
  };

  const send = useMutation({
    mutationFn: async (sendAt?: Date) => {
      if (!latest.current.to.length) throw new Error("Add someone to send this to.");
      if (editor && selectGap(editor)) throw new Error("Fill in the gap before you send this.");
      const taken = offers.on && editor ? await offers.check(editor.getText()) : null;
      if (taken) throw new Error(taken);
      await save();
      return client.send.mutate({ id: initial.id, sendAt });
    },
    onSuccess: ({ sendAt, held }) => {
      closed.current = true;
      if (held) {
        sayHeld();
        refreshDrafts();
      } else announce({ id: initial.id, to: latest.current.to, sendAt: sendAt ?? new Date() });
      onSent();
    },
  });

  const keep = useMutation({
    mutationFn: async () => {
      if (!latest.current.to.length) throw new Error("Add someone to send this to.");
      await save();
    },
    onSuccess: () => {
      closed.current = true;
      refreshDrafts();
      onClose();
    },
  });

  const discard = async () => {
    closed.current = true;
    clearTimeout(timer.current);
    onClose();
    await queue.current.catch(() => {});
    await client.discardDraft.mutate({ id: initial.id }).catch(() => {});
    refreshDrafts();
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
    <FileDrop
      add={attachments.add}
      className="sheet flex min-h-0 flex-col rounded-lg shadow-sheet max-wide:flex-1"
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (attachments.busy) return;
          if (saveOnly) keep.mutate();
          else if (!send.isPending) check(() => send.mutate(undefined));
        } else if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {/* On a phone everything above the buttons scrolls, so the letter gets the room. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto wide:contents">
        {!isReply && boxes.length > 1 && (
          <div className="flex h-11 shrink-0 items-center gap-1.5 border-b pr-1 pl-4">
            <span className="w-10 shrink-0 text-soft">From</span>
            <MailboxSelect
              label="From"
              value={draft.mailboxId}
              onChange={changeSender}
              className="-ml-2 flex-1 px-2!"
            />
          </div>
        )}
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
        <div className="flex-1 wide:min-h-0 wide:overflow-y-auto">
          <EditorContent editor={editor} />
          <div className="px-4 pb-3 empty:hidden">
            <FileList attachments={attachments} />
          </div>
        </div>
      </div>
      <div className="border-t px-3 pt-2.5 pb-2.5">
        {(send.error ?? keep.error) && (
          <p role="alert" className="px-1 pb-2 text-sm font-medium text-ember">
            {(send.error ?? keep.error)?.message}
          </p>
        )}
        <ClashNote {...clash} />
        <DraftAdvice draft={draft} />
        <DraftFollowUp draft={draft} save={save} />
        <div className="flex flex-wrap items-center gap-0.5">
          {saveOnly ? (
            <button
              type="button"
              className="btn btn-go mr-1 px-4"
              disabled={keep.isPending || attachments.busy}
              onClick={() => keep.mutate()}
            >
              {attachments.busy ? "Adding files" : "Save changes"}{" "}
              <span aria-hidden="true" className="key opacity-80 max-wide:hidden">
                ⌘ Enter
              </span>
            </button>
          ) : (
            <SendButton
              keys="⌘ Enter"
              label={attachments.busy ? "Adding files" : "Send"}
              disabled={send.isPending || attachments.busy}
              onSend={(at) => check(() => send.mutate(at))}
            />
          )}
          <AttachButton add={attachments.add} />
          <OfferTimes
            threadId={initial.threadId}
            draftId={initial.id}
            onInsert={(text) => editor?.chain().focus().insertContent(textToHtml(text)).run()}
          />
          <SavedTextMenu
            to={draft.to[0]}
            me={boxOf(draft.mailboxId).name}
            current={
              isUnwritten(draft.html, boxOf(draft.mailboxId).signature)
                ? null
                : {
                    html: swapSignature(draft.html, boxOf(draft.mailboxId).signature, ""),
                    subject: isReply ? "" : draft.subject,
                  }
            }
            onInsert={({ html, subject }) => {
              if (subject && !isReply && !latest.current.subject.trim()) change({ subject });
              editor?.chain().focus().insertContent(html).run();
              if (editor) selectGap(editor);
            }}
          />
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
            className="btn-icon"
            aria-pressed={draft.track}
            aria-label="Track opens"
            title={draft.track ? "Tracking opens" : "Track opens"}
            onClick={() => change({ track: !draft.track })}
          >
            {draft.track ? <Eye size={17} /> : <EyeSlash size={17} />}
          </button>
          {!saveOnly && <DeleteDraft onClick={discard} className="ml-auto wide:hidden" />}
        </div>
        {draft.track && <TrackNote canTrack={canTrack} />}
        <div className="-mb-1 flex items-center">
          <p className="px-1 text-sm text-soft" aria-live="polite">
            {saving === "saved" && <span className="max-wide:hidden">Draft saved</span>}
            {saving === "failed" && "Draft not saved. Check your connection."}
          </p>
          {!saveOnly && <DeleteDraft onClick={discard} className="ml-auto max-wide:hidden" />}
        </div>
      </div>
    </FileDrop>
  );
}

function DeleteDraft({ onClick, className }: { onClick: () => void; className: string }) {
  return (
    <button
      type="button"
      className={clsx("btn-icon", className)}
      aria-label="Delete this draft"
      title="Delete this draft"
      onClick={onClick}
    >
      <Trash size={16} />
    </button>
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
      // A phone has no room for these, and its keyboard has its own.
      className="btn-icon max-wide:hidden"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
