import { useRef, useState } from "react";
import type { MailFile } from "@/lib/trpc";
import { AttachButton, FileDrop, FileList, useAttachments } from "./attachments";
import { Mic } from "./mic";

/** Where the person writes to the agent: a line that grows, with files, sent with Enter. */
export function SayField({
  ref,
  label,
  placeholder,
  send,
  busy,
  onSend,
  onEscape,
}: {
  ref?: React.Ref<HTMLTextAreaElement>;
  label: string;
  placeholder: string;
  /** What the button says. */
  send: string;
  busy?: boolean;
  onSend: (text: string, files: MailFile[]) => void;
  onEscape?: () => void;
}) {
  const [text, setText] = useState("");
  // A fresh set of files for every message.
  const [round, setRound] = useState(0);
  return (
    <Inner
      key={round}
      {...{ ref, label, placeholder, send, busy, onEscape, text, setText }}
      onSend={(files) => {
        onSend(text.trim(), files);
        setText("");
        setRound((n) => n + 1);
      }}
    />
  );
}

function Inner({
  ref,
  label,
  placeholder,
  send,
  busy,
  text,
  setText,
  onSend,
  onEscape,
}: {
  ref?: React.Ref<HTMLTextAreaElement>;
  label: string;
  placeholder: string;
  send: string;
  busy?: boolean;
  text: string;
  setText: (text: string) => void;
  onSend: (files: MailFile[]) => void;
  onEscape?: () => void;
}) {
  const attachments = useAttachments([]);
  const field = useRef<HTMLTextAreaElement>(null);
  const ready = text.trim().length > 0 && !busy && !attachments.busy;
  return (
    <FileDrop add={attachments.add} className="rounded-lg">
      <form
        className="rounded-lg border border-soft py-1 pr-1 pl-4 focus-within:outline-2 focus-within:outline-ink"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSend(attachments.files);
        }}
      >
        {attachments.items.length > 0 && (
          <div className="-mt-1 mr-3 mb-1">
            <FileList attachments={attachments} />
          </div>
        )}
        <div className="flex items-end gap-1">
          <textarea
            ref={(element) => {
              field.current = element;
              if (typeof ref === "function") ref(element);
              else if (ref) ref.current = element;
            }}
            rows={1}
            aria-label={label}
            maxLength={20_000}
            className="field-sizing-content max-h-44 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-lg leading-normal outline-none"
            placeholder={placeholder}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                if (ready) onSend(attachments.files);
              } else if (event.key === "Escape") {
                event.stopPropagation();
                event.currentTarget.blur();
                onEscape?.();
              }
            }}
          />
          <Mic value={text} onChange={setText} />
          <AttachButton add={attachments.add} />
          {(text.trim() || attachments.busy) && (
            <button type="submit" className="btn btn-go" disabled={!ready}>
              {attachments.busy ? "Adding files" : send}
            </button>
          )}
        </div>
      </form>
      {attachments.files.length > 0 && !text.trim() && (
        <p className="px-4 pt-1 text-sm text-soft">Say what to do with it.</p>
      )}
    </FileDrop>
  );
}
