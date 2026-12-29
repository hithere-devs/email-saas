import { Microphone } from "@phosphor-icons/react";
import clsx from "clsx";
import { useRef } from "react";
import { joinSpoken, useDictation } from "@/lib/voice";

/** Speaks into a field. What was there stays, and the words show up as they are said. */
export function Mic({
  value,
  onChange,
  onDone,
  className,
}: {
  value: string;
  onChange: (text: string) => void;
  /** It has stopped listening, with everything that is in the field then. */
  onDone?: (text: string) => void;
  className?: string;
}) {
  const before = useRef("");
  const { possible, state, toggle } = useDictation((text, done) => {
    const all = joinSpoken(before.current, text);
    onChange(all);
    if (done && text) onDone?.(all);
  });
  if (!possible) return null;
  const on = state === "listening";
  const name = on ? "Stop listening" : state === "writing" ? "Writing down" : "Speak instead";
  return (
    <button
      type="button"
      className={clsx("btn-icon", on && "bg-go! text-on-go!", className)}
      aria-label={name}
      aria-pressed={on}
      title={name}
      disabled={state === "writing"}
      onClick={() => {
        if (state === "off") before.current = value;
        toggle();
      }}
    >
      <Microphone size={17} weight={on ? "fill" : "regular"} className={on ? "wait-soft" : ""} />
    </button>
  );
}
