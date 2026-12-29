import { Popover } from "@base-ui/react/popover";
import { CalendarPlus } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useState } from "react";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { Pick } from "./bits";
import { useCalendarOn, useCalendarSettings } from "./hooks";
import { clockTime, dayTitle, fromKey, minutesWords } from "./lib";

const lengths = [15, 20, 30, 45, 60, 90, 120];

/** Puts times that are really free into a letter. Suggested ones are chosen already. */
export function OfferTimes({
  threadId,
  draftId,
  onInsert,
  children,
}: {
  threadId?: string | null;
  draftId?: string;
  onInsert: (text: string) => void;
  /** Another button than the small one with a picture. */
  children?: React.ReactElement<Record<string, unknown>>;
}) {
  const on = useCalendarOn();
  const [open, setOpen] = useState(false);
  if (!on) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          children ?? (
            <button
              type="button"
              className="btn-icon"
              aria-label="Offer times"
              title="Offer times you have free"
            >
              <CalendarPlus size={17} />
            </button>
          )
        }
      />
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="start" collisionPadding={12} className="z-50">
          <Popover.Popup className="popup w-[22rem] max-w-[calc(100vw-1.5rem)] p-0!">
            <Times
              about={{ threadId, draftId }}
              onDone={(text) => {
                setOpen(false);
                onInsert(text);
              }}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Times({
  about,
  onDone,
}: {
  about: { threadId?: string | null; draftId?: string };
  onDone: (text: string) => void;
}) {
  const trpc = useTRPC();
  const settings = useCalendarSettings();
  const [length, setLength] = useState(settings?.length ?? 30);
  const { data } = useQuery(trpc.calendar.free.queryOptions({ length }, { staleTime: 0 }));
  const [picked, setPicked] = useState<number[] | null>(null);
  const [days, setDays] = useState(4);
  // Another length has other times, so the choice starts again from what is suggested.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the length changes
  useEffect(() => setPicked(null), [length]);
  const chosen = picked ?? data?.suggested.map(Number) ?? [];
  const offer = useMutation(
    trpc.calendar.offer.mutationOptions({ onSuccess: ({ text }) => onDone(text) }),
  );
  const toggle = (at: number) =>
    setPicked(chosen.includes(at) ? chosen.filter((c) => c !== at) : [...chosen, at]);
  const clock = settings?.clock ?? "12";
  return (
    <div className="flex max-h-[min(30rem,70dvh,var(--available-height))] flex-col">
      <div className="flex items-center gap-3 border-b px-3.5 py-2.5">
        <Popover.Title className="font-semibold">Offer times</Popover.Title>
        <Pick
          label="How long"
          className="ml-auto min-h-9! py-1!"
          value={length}
          options={[...new Set([...lengths, length])]
            .sort((a, b) => a - b)
            .map((m) => [m, minutesWords(m)] as const)}
          onChange={setLength}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2">
        {!data && <p className="py-3 text-soft">Looking at your calendar</p>}
        {data && !data.connected && (
          <p className="py-3 text-pretty">
            No calendar is connected yet, so every working hour looks free.{" "}
            <button type="button" className="link" onClick={() => go("settings", "calendar")}>
              Add a calendar
            </button>
          </p>
        )}
        {data && !data.days.length && (
          <p className="py-3 text-pretty">
            Nothing is free in the days you look ahead. Try a shorter time, or change your hours in
            the settings.
          </p>
        )}
        {data?.days.slice(0, days).map((day) => (
          <section key={day.day} className="py-1.5" aria-label={dayTitle(fromKey(day.day))}>
            <h3 className="pb-1 text-sm text-soft">{dayTitle(fromKey(day.day))}</h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(4.4rem,1fr))] gap-1">
              {day.starts.map((start) => {
                const at = Number(start);
                const is = chosen.includes(at);
                return (
                  <button
                    key={at}
                    type="button"
                    aria-pressed={is}
                    className={clsx(
                      "h-8 rounded-md px-1 pointer-coarse:h-11",
                      is ? "bg-go font-semibold text-on-go" : "bg-ink/6 hover:bg-ink/12",
                    )}
                    onClick={() => toggle(at)}
                  >
                    {clockTime(start, clock)}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {data && data.days.length > days && (
          <button type="button" className="link my-2" onClick={() => setDays(days + 7)}>
            Later days
          </button>
        )}
      </div>
      <div className="grid gap-1.5 border-t px-3.5 py-2.5">
        {offer.error && (
          <p role="alert" className="font-medium text-ember">
            {offer.error.message}
          </p>
        )}
        <button
          type="button"
          className="btn btn-go w-full"
          disabled={!chosen.length || chosen.length > 12 || offer.isPending}
          onClick={() =>
            offer.mutate({ ...about, length, starts: chosen.map((at) => new Date(at)) })
          }
        >
          {chosen.length > 12
            ? "At most 12 at once"
            : chosen.length
              ? `Put ${chosen.length === 1 ? "this time" : `these ${chosen.length} times`} in`
              : "Choose a time"}
        </button>
      </div>
    </div>
  );
}
