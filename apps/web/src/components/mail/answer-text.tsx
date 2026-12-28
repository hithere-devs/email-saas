import { useImperativeHandle, useRef } from "react";
import { findGap, splitGaps } from "@/lib/gaps";

export type AnswerTextHandle = {
  /** Selects the next [gap] so typing replaces it. Returns false when there is none. */
  fillGap: () => boolean;
  focus: () => void;
  /** Puts words where the cursor was, in a paragraph of their own. */
  insert: (text: string) => void;
};

/** Plain text you can edit in place. It grows with its words and marks gaps to fill in. */
export function AnswerText({
  ref,
  value,
  label,
  readOnly,
  onChange,
  onSend,
  onLeave,
}: {
  ref?: React.Ref<AnswerTextHandle>;
  value: string;
  label: string;
  readOnly?: boolean;
  onChange: (text: string) => void;
  onSend?: () => void;
  /** Escape, or Enter after the last gap is filled. */
  onLeave?: () => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const filling = useRef(false);
  const fillGap = () => {
    const box = area.current;
    const gap = box && findGap(box.value);
    if (!gap) return false;
    box.focus();
    box.setSelectionRange(gap.start, gap.end);
    filling.current = true;
    return true;
  };
  const insert = (text: string) => {
    const at = area.current?.selectionStart ?? value.length;
    const before = value.slice(0, at).trimEnd();
    const after = value.slice(at).trimStart();
    onChange([before, text, after].filter(Boolean).join("\n\n"));
  };
  useImperativeHandle(ref, () => ({ fillGap, insert, focus: () => area.current?.focus() }));

  const same = "letter col-start-1 row-start-1 w-full whitespace-pre-wrap";
  return (
    <div className="grid">
      <div aria-hidden="true" className={`${same} pointer-events-none invisible`}>
        {/* The extra character keeps room for an empty last line. */}
        {value}{" "}
      </div>
      <div aria-hidden="true" className={`${same} pointer-events-none text-transparent`}>
        {splitGaps(value).map((part) =>
          part.gap ? (
            <mark key={part.at} className="gap">
              {part.text}
            </mark>
          ) : (
            <span key={part.at}>{part.text}</span>
          ),
        )}
      </div>
      <textarea
        ref={area}
        aria-label={label}
        rows={1}
        readOnly={readOnly}
        value={value}
        className={`${same} resize-none overflow-hidden bg-transparent outline-none`}
        onChange={(event) => onChange(event.target.value)}
        onPointerDown={() => {
          filling.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.stopPropagation();
            onSend?.();
          } else if (event.key === "Enter" && filling.current && !event.shiftKey) {
            // Enter after filling a gap goes to the next one, then to the Send button.
            event.preventDefault();
            if (!fillGap()) {
              filling.current = false;
              onLeave?.();
            }
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onLeave?.();
          }
        }}
      />
    </div>
  );
}
