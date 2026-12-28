import { Menu } from "@base-ui/react/menu";
import { useEffect, useMemo, useRef, useState } from "react";
import { dayAndTime } from "@/lib/format";
import { snoozeChoices } from "@/lib/snooze";

export function SnoozeMenu({
  open: controlled,
  onOpenChange,
  onPick,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onPick: (until: Date) => void;
  children: React.ReactElement<Record<string, unknown>>;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const change = onOpenChange ?? setOwn;
  const first = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: choices depend on the time it opens
  const choices = useMemo(() => snoozeChoices(), [open]);
  // Opened with a key, Enter should pick the first time straight away.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => first.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return (
    <Menu.Root open={open} onOpenChange={change}>
      <Menu.Trigger render={children} />
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="start" collisionPadding={12} className="z-50">
          <Menu.Popup
            className="popup"
            onKeyDown={(event) => {
              const choice = choices[Number(event.key) - 1];
              if (!choice) return;
              event.preventDefault();
              event.stopPropagation();
              change(false);
              onPick(choice.until);
            }}
          >
            <p className="px-2.5 pt-1 pb-1.5 text-sm text-soft">Bring it back</p>
            {choices.map((choice, index) => (
              <Menu.Item
                key={choice.name}
                ref={index === 0 ? first : undefined}
                className="popup-item"
                onClick={() => onPick(choice.until)}
              >
                <span aria-hidden="true" className="key text-soft max-wide:hidden">
                  {index + 1}
                </span>
                {choice.name}
                <span className="ml-auto pl-8 text-soft">{dayAndTime(choice.until)}</span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
