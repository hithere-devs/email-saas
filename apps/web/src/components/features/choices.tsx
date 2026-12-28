import { useId } from "react";
import { Setting } from "../mail/controls";
import { useDesk } from "../mail/desk";
import { Dot } from "../mail/mailbox";

/** Settings that belong together, under a small heading. */
export function Group({
  title,
  text,
  children,
}: {
  title: string;
  text?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-12">
      <h2 className="flare text-2xl">{title}</h2>
      {text && <p className="mt-1.5 max-w-[62ch] text-pretty text-soft">{text}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** Several things that can each be chosen. */
export function Checks<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; name: React.ReactNode; text?: string }[];
  value: T[];
  onChange: (value: T[]) => void;
}) {
  const id = useId();
  return (
    <fieldset className="-mx-3 grid gap-0.5 wide:grid-cols-2" aria-label={label}>
      {options.map((option) => (
        <label
          key={option.id}
          className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md px-3 py-2 hover:bg-hover has-focus-visible:outline-2 has-focus-visible:outline-ink"
        >
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0 accent-go outline-none"
            aria-describedby={option.text ? `${id}-${option.id}` : undefined}
            checked={value.includes(option.id)}
            onChange={(event) =>
              onChange(
                options
                  .map((o) => o.id)
                  .filter((o) => (o === option.id ? event.target.checked : value.includes(o))),
              )
            }
          />
          <span className="min-w-0">
            <span className="block font-medium">{option.name}</span>
            {option.text && (
              <span id={`${id}-${option.id}`} className="block text-soft">
                {option.text}
              </span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Which mailboxes something is for. All of them also means ones that are added later. */
export function MailboxChoice({
  title,
  text,
  value,
  onChange,
}: {
  title: string;
  text: string;
  value: string[] | null;
  onChange: (value: string[] | null) => void;
}) {
  const { boxes } = useDesk();
  if (boxes.length < 2) return null;
  const all = boxes.map((box) => box.id);
  return (
    <Setting title={title} text={text} below>
      <Checks
        label={title}
        options={boxes.map((box) => ({
          id: box.id,
          name: (
            <span className="flex items-center gap-2">
              <Dot box={box} /> {box.label}
            </span>
          ),
          text: box.address,
        }))}
        value={value ?? all}
        onChange={(next) => onChange(next.length === all.length ? null : next)}
      />
    </Setting>
  );
}
