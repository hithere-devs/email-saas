import { Menu } from "@base-ui/react/menu";
import { Select } from "@base-ui/react/select";
import { CaretDown, Check } from "@phosphor-icons/react";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { go } from "@/lib/routes";
import { may, type Right } from "@/lib/team";
import type { Mailbox } from "@/lib/trpc";
import { useIsOn } from "@/lib/use-features";
import { useKeys } from "@/lib/use-keys";
import { useDesk } from "./desk";

export const Tag = ({ box, className }: { box: Mailbox; className?: string }) => (
  <span data-color={box.color} title={box.address} className={clsx("tag", className)}>
    {box.label}
  </span>
);

/** Says whose mail this is, only while mail from several mailboxes is on screen together. */
export function MailboxTag({ id, className }: { id: string | null; className?: string }) {
  const { tagged, boxes } = useDesk();
  const box = boxes.find((b) => b.id === id);
  return tagged && box ? <Tag box={box} className={className} /> : null;
}

export const Dot = ({ box }: { box: Mailbox }) => (
  <span aria-hidden="true" data-color={box.color} className="tag-dot" />
);

/** One look at all mail, or at one mailbox. With a single mailbox there is nothing to choose. */
export function Switcher() {
  const { boxes, only, pickMailbox } = useDesk();
  const [open, setOpen] = useState(false);
  const first = useRef<HTMLElement>(null);
  const team = useIsOn("team");
  const many = boxes.length > 1 || team;
  useKeys({ m: many && (() => setOpen(true)) });
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => first.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  if (!many) return null;

  const together = boxes.filter((box) => box.inCombined);
  const choices = [null, ...boxes];
  const pick = (box: Mailbox | null) => {
    setOpen(false);
    pickMailbox(box?.id ?? null);
  };
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger
        aria-label={`Mailbox: ${only?.label ?? "all mailboxes"}. Switch`}
        aria-keyshortcuts="M"
        title="Switch mailbox (M)"
        className="flex h-8 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 font-semibold hover:bg-hover data-popup-open:bg-hover"
      >
        {only && <Dot box={only} />}
        <span className="max-w-[4.5rem] truncate wide:max-w-[9rem]">
          {only ? (
            only.label
          ) : (
            <>
              All <span className="max-wide:hidden">mailboxes</span>
            </>
          )}
        </span>
        <CaretDown size={11} weight="bold" className="shrink-0 text-soft" aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="start" collisionPadding={8} className="z-50">
          <Menu.Popup
            className="popup w-72"
            // The keys work on the mail again right after a choice, not on this button.
            finalFocus={false}
            onKeyDown={(event) => {
              const choice = /^\d$/.test(event.key) ? choices[Number(event.key)] : undefined;
              if (choice === undefined) return;
              event.preventDefault();
              event.stopPropagation();
              pick(choice);
            }}
          >
            {choices.map((box, index) => {
              const chosen = (box?.id ?? null) === (only?.id ?? null);
              return (
                <Menu.Item
                  key={box?.id ?? "all"}
                  ref={index === 0 ? first : undefined}
                  aria-current={chosen || undefined}
                  className="popup-item"
                  onClick={() => pick(box)}
                >
                  <span aria-hidden="true" className="key text-soft max-wide:hidden">
                    {index}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      {box && <Dot box={box} />}
                      <span className={clsx("truncate", chosen && "font-semibold")}>
                        {box?.label ?? "All mailboxes"}
                      </span>
                    </span>
                    <span className="block truncate text-sm text-soft">
                      {box
                        ? box.address
                        : together.length < boxes.length
                          ? together.map((b) => b.label).join(", ") || "None are included yet"
                          : "Everything in one place"}
                    </span>
                  </span>
                  {chosen && <Check size={15} weight="bold" aria-hidden="true" />}
                </Menu.Item>
              );
            })}
            <Menu.Separator className="my-1 border-t" />
            {team && (
              <Menu.Item className="popup-item" onClick={() => go("team")}>
                Work in shared mailboxes
              </Menu.Item>
            )}
            <Menu.Item className="popup-item" onClick={() => go("settings", "mailboxes")}>
              Add or change mailboxes
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Picks one mailbox, or none of them when `none` says what that means. */
export function MailboxSelect({
  label,
  value,
  none,
  right = "answer",
  onChange,
  className,
}: {
  label: string;
  /** What someone has to be allowed to do with a mailbox to choose it here. */
  right?: Right;
  value: string | null;
  /** The words for "not one in particular". Leave out when a mailbox has to be chosen. */
  none?: string;
  onChange: (id: string | null) => void;
  className?: string;
}) {
  const boxes = useDesk().boxes.filter((box) => may(box, right));
  const chosen = boxes.find((box) => box.id === value);
  return (
    <Select.Root value={value ?? ""} onValueChange={(id) => onChange(id || null)}>
      <Select.Trigger
        aria-label={label}
        className={clsx(
          "flex h-9 min-w-0 items-center gap-2 rounded-md px-3 text-left hover:bg-hover data-popup-open:bg-hover",
          className,
        )}
      >
        {chosen ? (
          <>
            <Dot box={chosen} />
            <span className="shrink-0 font-semibold">{chosen.label}</span>
            <span className="min-w-0 truncate text-soft">{chosen.address}</span>
          </>
        ) : (
          <span className="font-semibold">{none}</span>
        )}
        <CaretDown size={11} weight="bold" className="ml-auto shrink-0 text-soft" />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner
          sideOffset={6}
          align="start"
          alignItemWithTrigger={false}
          collisionPadding={8}
          className="z-50"
        >
          <Select.Popup className="popup max-w-[min(24rem,90vw)]">
            {none && (
              <Select.Item value="" className="popup-item">
                <Select.ItemText>{none}</Select.ItemText>
              </Select.Item>
            )}
            {boxes.map((box) => (
              <Select.Item key={box.id} value={box.id} className="popup-item">
                <Dot box={box} />
                <Select.ItemText className="shrink-0 font-medium">{box.label}</Select.ItemText>
                <span className="truncate text-sm text-soft">{box.address}</span>
              </Select.Item>
            ))}
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
