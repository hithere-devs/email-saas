import { Menu } from "@base-ui/react/menu";
import { useMemo } from "react";
import { dayAndTime } from "@/lib/format";
import { snoozeChoices } from "@/lib/snooze";

export function SnoozeMenu({
  open,
  onOpenChange,
  onPick,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onPick: (until: Date) => void;
  children: React.ReactElement<Record<string, unknown>>;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: choices depend on the time it opens
  const choices = useMemo(() => snoozeChoices(), [open]);
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange}>
      <Menu.Trigger render={children} />
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" className="z-50">
          <Menu.Popup className="popup">
            {choices.map((choice) => (
              <Menu.Item
                key={choice.name}
                className="popup-item justify-between gap-6"
                onClick={() => onPick(choice.until)}
              >
                {choice.name}
                <span className="narrow text-faded">{dayAndTime(choice.until)}</span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
