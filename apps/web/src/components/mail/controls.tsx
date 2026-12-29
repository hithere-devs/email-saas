import { CaretRight, Minus, Plus } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useWanted } from "@/lib/find-setting";

export function Switch({
  label,
  describedBy,
  on,
  onChange,
}: {
  label: string;
  describedBy?: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-describedby={describedBy}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-10 shrink-0 rounded-md transition-colors duration-150 before:absolute before:-inset-2.5 before:content-[''] ${on ? "bg-go" : "bg-soft"}`}
    >
      <span
        className={`absolute top-1 left-1 size-4 rounded-sm bg-page transition-transform duration-150 ${on ? "translate-x-4" : ""}`}
      />
    </button>
  );
}

/** The choices most people never need. Closed, so the usual ones are easy to find. */
export function MoreChoices({
  title = "More choices",
  children,
}: {
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <details className="group/more mt-10 border-t">
      <summary className="flex list-none items-center gap-2 py-4 text-lg font-semibold hover:underline [&::-webkit-details-marker]:hidden">
        <CaretRight
          size={13}
          weight="bold"
          className="transition-transform group-open/more:rotate-90"
          aria-hidden="true"
        />
        {title}
      </summary>
      <div className="pt-2 pb-6">{children}</div>
    </details>
  );
}

/** One thing to decide: what it is on the left, the choice on the right or below. */
export function Setting({
  title,
  text,
  below,
  children,
}: {
  title: string;
  text?: React.ReactNode;
  /** The control needs the full width. */
  below?: boolean;
  children: React.ReactNode;
}) {
  const place = useWanted(title);
  return (
    <div
      ref={place}
      className={`border-t py-5 ${below ? "" : "grid items-start gap-x-10 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto]"}`}
    >
      <div className="min-w-0">
        <h2 className="text-lg font-semibold">{title}</h2>
        {text && <p className="mt-0.5 max-w-[62ch] text-pretty text-soft">{text}</p>}
      </div>
      <div className={below ? "mt-3" : "sm:pt-0.5"}>{children}</div>
    </div>
  );
}

/** A setting that is either on or off. */
export function SwitchSetting({
  title,
  text,
  on,
  onChange,
}: {
  title: string;
  text: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <Setting title={title} text={<span id={id}>{text}</span>}>
      <Switch label={title} describedBy={id} on={on} onChange={onChange} />
    </Setting>
  );
}

/** A few choices next to each other. */
export function Options<T extends string | number | boolean>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(([option, text]) => (
        <label
          key={String(option)}
          className="btn btn-line cursor-pointer has-checked:bg-go has-checked:text-on-go has-checked:shadow-none has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={value === option}
            onChange={() => onChange(option)}
          />
          {text}
        </label>
      ))}
    </div>
  );
}

export function Stepper({
  label,
  value,
  min,
  max,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: [one: string, many: string];
  onChange: (value: number) => void;
}) {
  return (
    <fieldset aria-label={label} className="flex items-center gap-3 text-lg">
      <span className="flex items-center rounded-md border border-soft">
        <button
          type="button"
          className="btn-icon"
          aria-label={`One ${unit[0]} less`}
          disabled={value <= min}
          onClick={() => onChange(value - 1)}
        >
          <Minus size={14} weight="bold" />
        </button>
        <output className="w-8 text-center font-semibold">{value}</output>
        <button
          type="button"
          className="btn-icon"
          aria-label={`One ${unit[0]} more`}
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
        >
          <Plus size={14} weight="bold" />
        </button>
      </span>
      {value === 1 ? unit[0] : unit[1]}
    </fieldset>
  );
}

/** Words that are saved on purpose, so a half-finished sentence never takes effect. */
export function Editable({
  label,
  value,
  placeholder,
  emptyLabel,
  oneLine,
  maxLength = 2000,
  onSave,
}: {
  label: string;
  value: string;
  placeholder?: string;
  /** What saving an emptied box does, when that is something special. */
  emptyLabel?: string;
  oneLine?: boolean;
  maxLength?: number;
  onSave: (text: string) => Promise<unknown>;
}) {
  const [text, setText] = useState(value);
  const saved = useRef(value);
  // Something learned in the background shows up, unless there are unsaved words here.
  useEffect(() => {
    setText((current) => (current === saved.current ? value : current));
    saved.current = value;
  }, [value]);
  const save = useMutation({ mutationFn: onSave });
  const keep = () => save.mutate(text.trim(), { onSuccess: () => setText(text.trim()) });
  const dirty = text !== value;
  const shared = {
    "aria-label": label,
    maxLength,
    placeholder,
    value: text,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setText(event.target.value),
  };
  return (
    <div className={oneLine ? "flex flex-wrap items-center gap-2" : ""}>
      {oneLine ? (
        <input
          {...shared}
          className="input max-w-[18rem]"
          onKeyDown={(event) => {
            if (event.key === "Enter" && dirty && text.trim()) keep();
          }}
        />
      ) : (
        <textarea
          {...shared}
          className="input field-sizing-content min-h-20 resize-none leading-normal"
        />
      )}
      {dirty && (
        <div className={oneLine ? "flex gap-1" : "mt-2 flex gap-1"}>
          <button
            type="button"
            className="btn btn-go"
            disabled={save.isPending || (oneLine && !text.trim())}
            onClick={keep}
          >
            {!text.trim() && emptyLabel ? emptyLabel : "Save"}
          </button>
          <button type="button" className="btn btn-text" onClick={() => setText(value)}>
            Put it back
          </button>
        </div>
      )}
      {save.isError && (
        <p role="alert" className="mt-2 font-medium text-ember">
          That was not saved. Try again.
        </p>
      )}
    </div>
  );
}
