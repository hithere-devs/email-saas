import { Popover } from "@base-ui/react/popover";
import { CaretDown } from "@phosphor-icons/react";
import { useMemo, useRef, useState } from "react";
import { planTime } from "@/lib/format";
import { earliest, fieldValue, sendLaterChoices } from "@/lib/send-later";

/** Times to send at, and a field for any other. Numbers pick, like everywhere else. */
export function LaterMenu({
  open,
  onOpenChange,
  current,
  title = "Send it",
  onPick,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The time it is set to now, when it is being moved. */
  current?: Date | null;
  /** What happens at that time. */
  title?: string;
  onPick: (at: Date) => void;
  children: React.ReactElement<Record<string, unknown>>;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: times depend on when it opens
  const choices = useMemo(() => sendLaterChoices(), [open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: times depend on when it opens
  const soonest = useMemo(() => earliest(), [open]);
  const list = useRef<HTMLDivElement>(null);
  const [custom, setCustom] = useState("");
  const chosen = custom || fieldValue(current ?? choices.at(-1)?.at ?? soonest);
  const tooSoon = !(new Date(chosen) >= soonest);
  const pick = (at: Date) => {
    onOpenChange(false);
    setCustom("");
    onPick(at);
  };
  const move = (by: 1 | -1) => {
    const buttons = [...(list.current?.querySelectorAll("button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[Math.max(0, Math.min(buttons.length - 1, at + by))]?.focus();
  };
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger render={children} />
      <Popover.Portal>
        <Popover.Positioner
          sideOffset={6}
          align="start"
          collisionPadding={12}
          className="z-50 outline-none"
        >
          <Popover.Popup
            aria-label={`${title} later`}
            className="popup w-80 whitespace-nowrap"
            onKeyDown={(event) => {
              if ((event.target as HTMLElement).tagName === "INPUT") return;
              const choice = choices[Number(event.key) - 1];
              if (choice) pick(choice.at);
              else if (event.key === "ArrowDown") move(1);
              else if (event.key === "ArrowUp") move(-1);
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <p className="px-2.5 pt-1 pb-1.5 text-sm text-soft">{title}</p>
            <div ref={list}>
              {choices.map((choice, index) => (
                <button
                  key={choice.name}
                  type="button"
                  className="popup-item hover:bg-field focus:bg-field"
                  onClick={() => pick(choice.at)}
                >
                  <span aria-hidden="true" className="key text-soft max-wide:hidden">
                    {index + 1}
                  </span>
                  {choice.name}
                  <span className="ml-auto pl-6 text-soft">{planTime(choice.at)}</span>
                </button>
              ))}
            </div>
            <form
              className="mt-1 grid gap-2 border-t px-2.5 pt-2.5 pb-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                if (!tooSoon) pick(new Date(chosen));
              }}
            >
              <label className="grid gap-1 text-sm text-soft">
                Or at another time
                <input
                  type="datetime-local"
                  className="input h-9 min-h-0! wide:text-base! text-ink"
                  value={chosen}
                  min={fieldValue(soonest)}
                  onChange={(event) => setCustom(event.target.value)}
                />
              </label>
              {tooSoon && (
                <p role="alert" className="text-sm font-medium whitespace-normal text-ember">
                  Pick a time at least five minutes from now.
                </p>
              )}
              <button type="submit" className="btn btn-line" disabled={tooSoon}>
                {tooSoon ? "Schedule it" : `Schedule for ${planTime(new Date(chosen))}`}
              </button>
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Send now, or open the times to send it later. */
export function SendButton({
  ref,
  label = "Send",
  keys,
  disabled,
  later,
  onLater,
  onSend,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  label?: string;
  keys?: string;
  disabled?: boolean;
  /** Whether the times are open. Left out, the button looks after it itself. */
  later?: boolean;
  onLater?: (open: boolean) => void;
  onSend: (at?: Date) => void;
}) {
  const [own, setOwn] = useState(false);
  return (
    <span className="mr-1 inline-flex">
      <button
        ref={ref}
        type="button"
        className="btn btn-go rounded-r-none pr-3 pl-4"
        disabled={disabled}
        onClick={() => onSend()}
      >
        {label}
        {keys && !disabled && (
          <span aria-hidden="true" className="key opacity-80 max-wide:hidden">
            {keys}
          </span>
        )}
      </button>
      <LaterMenu open={later ?? own} onOpenChange={onLater ?? setOwn} onPick={onSend}>
        <button
          type="button"
          className="btn btn-go ml-px rounded-l-none px-2"
          aria-label="Send later"
          title="Send later"
          disabled={disabled}
        >
          <CaretDown size={12} weight="bold" />
        </button>
      </LaterMenu>
    </span>
  );
}
