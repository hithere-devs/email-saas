import { Dialog } from "@base-ui/react/dialog";
import { X } from "@phosphor-icons/react";

const groups: [string, [string, string][]][] = [
  [
    "Move around",
    [
      ["J", "Next conversation"],
      ["K", "Previous conversation"],
      ["Enter", "Open"],
      ["Esc", "Back to the list"],
      ["1 to 4", "Switch lanes"],
      ["/", "Search, ask or run a command"],
    ],
  ],
  [
    "Deal with mail",
    [
      ["E", "Done"],
      ["H", "Snooze"],
      ["S", "Star"],
      ["U", "Mark unread"],
      ["#", "Move to trash"],
      ["X", "Select"],
      ["Z", "Undo"],
    ],
  ],
  [
    "Write",
    [
      ["C", "New message"],
      ["R", "Reply"],
      ["⌘ Enter", "Send"],
    ],
  ],
];

export function Shortcuts({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[rgb(10_20_45/0.45)]" />
        <Dialog.Popup className="fixed inset-x-3 top-3 z-50 mx-auto max-h-[calc(100dvh-1.5rem)] max-w-2xl overflow-y-auto rounded-lg border bg-sheet p-6 shadow-lift sm:top-[12vh]">
          <div className="mb-5 flex items-center justify-between">
            <Dialog.Title className="wide text-2xl font-bold">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="grid gap-8 sm:grid-cols-3">
            {groups.map(([name, keys]) => (
              <section key={name}>
                <h3 className="mb-3 font-semibold">{name}</h3>
                <dl className="grid gap-2 text-sm">
                  {keys.map(([key, does]) => (
                    <div key={key} className="flex items-center justify-between gap-4">
                      <dt className="text-faded">{does}</dt>
                      <dd className="key shrink-0">{key}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
