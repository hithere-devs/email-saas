import { X } from "@phosphor-icons/react";
import { format } from "date-fns";
import { useId, useState } from "react";
import { useWanted } from "@/lib/find-setting";
import { useDesk } from "../mail/desk";
import { Tag } from "../mail/mailbox";

/* Small parts for the settings of features. */

/** A heading over settings that belong together. */
export function Group({
  title,
  text,
  children,
}: {
  title: string;
  text?: string;
  children: React.ReactNode;
}) {
  const place = useWanted(title);
  return (
    <section ref={place} className="mt-12 first:mt-0">
      <h2 className="flare text-2xl">{title}</h2>
      {text && <p className="mt-1.5 max-w-[62ch] text-pretty text-soft">{text}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** A number that is saved when the person is done with it. What does not fit is put right. */
export function NumberField({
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
  /** What comes after it, like "a day". */
  unit?: string;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const save = () => {
    const n = Math.round(Number(text));
    if (text?.trim() && Number.isFinite(n)) {
      const fits = Math.max(min, Math.min(max, n));
      if (fits !== value) onChange(fits);
    }
    setText(null);
  };
  return (
    <span className="inline-flex items-center gap-2.5 text-lg">
      <input
        type="number"
        inputMode="numeric"
        aria-label={label}
        min={min}
        max={max}
        className="input w-24! pointer-coarse:min-h-11"
        value={text ?? value}
        onChange={(event) => setText(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => event.key === "Enter" && save()}
      />
      {unit}
    </span>
  );
}

const hourName = (hour: number) =>
  hour === 24 ? "midnight" : format(new Date(2020, 0, 1, hour), "haaa");
export function HourSelect({
  label,
  value,
  from,
  to,
  onChange,
}: {
  label: string;
  value: number;
  from: number;
  to: number;
  onChange: (hour: number) => void;
}) {
  return (
    <select
      aria-label={label}
      className="input w-auto! pr-2! pointer-coarse:min-h-11"
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((hour) => (
        <option key={hour} value={hour} className="bg-sheet text-ink">
          {hourName(hour)}
        </option>
      ))}
    </select>
  );
}

/** A few ways to do something, each with what it means. */
export function Ways<T extends string>({
  label,
  ways,
  value,
  onChange,
}: {
  label: string;
  ways: readonly (readonly [value: T, name: string, text: string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="-mx-4 grid gap-1">
      {ways.map(([way, title, text]) => (
        <label
          key={way}
          className="flex cursor-pointer items-start gap-3 rounded-lg px-4 py-3 hover:bg-hover has-checked:field has-focus-visible:outline-2 has-focus-visible:outline-ink"
        >
          <input
            type="radio"
            name={name}
            className="mt-1 size-4 shrink-0 accent-go outline-none"
            checked={value === way}
            onChange={() => onChange(way)}
          />
          <span>
            <span className="block text-lg font-semibold">{title}</span>
            <span className="block text-pretty text-soft">{text}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** Any number of these. At least one, when `atLeastOne` says so. */
export function Several<T extends string | number>({
  label,
  options,
  value,
  atLeastOne,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: readonly T[];
  atLeastOne?: boolean;
  onChange: (value: T[]) => void;
}) {
  return (
    <fieldset aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(([option, text]) => {
        const on = value.includes(option);
        return (
          <label
            key={String(option)}
            className="btn btn-line cursor-pointer has-checked:bg-go has-checked:text-on-go has-checked:shadow-none has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
          >
            <input
              type="checkbox"
              className="sr-only"
              checked={on}
              disabled={on && atLeastOne && value.length === 1}
              onChange={() =>
                onChange(
                  on
                    ? value.filter((v) => v !== option)
                    : options.map(([o]) => o).filter((o) => o === option || value.includes(o)),
                )
              }
            />
            {text}
          </label>
        );
      })}
    </fieldset>
  );
}

/** Which mailboxes something is for. Null means all of them, also ones that are added later. */
export function MailboxesField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string[] | null;
  onChange: (value: string[] | null) => void;
}) {
  const { boxes } = useDesk();
  return (
    <fieldset aria-label={label} className="flex flex-wrap gap-1.5">
      <button
        type="button"
        aria-pressed={value === null}
        className={`btn ${value === null ? "btn-go" : "btn-line"}`}
        onClick={() => onChange(null)}
      >
        All of them
      </button>
      {boxes.map((box) => {
        const on = value?.includes(box.id) ?? false;
        return (
          <button
            key={box.id}
            type="button"
            aria-pressed={on}
            className={`btn px-2.5! ${on ? "btn-go" : "btn-line"}`}
            onClick={() => {
              const next = on ? value?.filter((id) => id !== box.id) : [...(value ?? []), box.id];
              onChange(next?.length ? next : null);
            }}
          >
            <Tag box={box} />
          </button>
        );
      })}
    </fieldset>
  );
}

const entry = /^([^\s@,;]+)?@?[^\s@,;]+\.[^\s@,;.]+$/;
/** A list of addresses and domains that is changed one by one. */
export function AddressList({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const id = useId();
  const add = () => {
    const words = text
      .toLowerCase()
      .split(/[\s,;]+/)
      .filter(Boolean);
    const wrong = words.find((word) => !entry.test(word));
    if (wrong) return setProblem(`"${wrong}" is not an address or a domain like example.com.`);
    setProblem("");
    setText("");
    const next = [...new Set([...value, ...words])];
    if (next.length > value.length) onChange(next);
  };
  return (
    <div>
      {value.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-1.5">
          {value.map((item) => (
            <li
              key={item}
              className="flex h-8 max-w-full items-center rounded-md bg-hover pl-2.5 pointer-coarse:h-11"
            >
              <span className="truncate">{item}</span>
              <button
                type="button"
                aria-label={`Remove ${item}`}
                className="btn-icon"
                onClick={() => onChange(value.filter((v) => v !== item))}
              >
                <X size={12} weight="bold" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex max-w-[26rem] gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <input
          aria-label={label}
          aria-describedby={problem ? id : undefined}
          aria-invalid={Boolean(problem)}
          placeholder="maya@example.com or example.com"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="input min-w-0 flex-1 pointer-coarse:min-h-11"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="btn btn-line h-10!" disabled={!text.trim()}>
          Add
        </button>
      </form>
      {problem && (
        <p id={id} role="alert" className="mt-2 font-medium text-ember">
          {problem}
        </p>
      )}
    </div>
  );
}
