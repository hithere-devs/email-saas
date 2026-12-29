import { Menu } from "@base-ui/react/menu";
import { CaretDown } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { plural, recently } from "@/lib/format";
import { go } from "@/lib/routes";
import { type NewSender, useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { useThreadActions } from "@/lib/use-thread-actions";
import { Side, useDesk } from "../../mail/desk";
import { MailboxTag } from "../../mail/mailbox";
import { ListSkeleton } from "../../mail/thread-list";
import { useDecide } from "./decide";

/** People who wrote for the first time. Each one gets a yes or a no, once. */
export function ScreenerPage() {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const { feature } = useFeature("screener");
  const { data, isPending } = useQuery(
    trpc.screener.waiting.queryOptions(scope, { refetchInterval: 30_000 }),
  );
  const decide = useDecide();
  const act = useThreadActions();
  const say = (sender: NewSender, how: "in" | "read" | "rest" | "out" | "place") => {
    const name = sender.name || sender.address;
    const place = `@${sender.address.split("@").at(-1)}`;
    const out = how === "out" || how === "place";
    decide.mutate(
      {
        who: [how === "place" ? place : sender.address],
        name: how === "place" ? place : sender.name,
        ...(out
          ? { allow: false, to: feature?.settings.to }
          : { allow: true, ...(how !== "in" && { lane: how }) }),
      },
      {
        onSuccess: ({ moved }) => {
          if (!out) return void toast(`${name} is let in`);
          toast(
            `You won't hear from ${how === "place" ? `anyone at ${place.slice(1)}` : name} again`,
            {
              duration: 8000,
              action: {
                label: "Let them in",
                onClick: async () => {
                  await decide.mutateAsync({
                    who: [how === "place" ? place : sender.address],
                    allow: true,
                  });
                  act(
                    moved.map((m) => m.id),
                    { status: "inbox" },
                  );
                },
              },
            },
          );
        },
      },
    );
  };
  if (isPending) return <ListSkeleton />;
  return (
    <div className="h-full overflow-y-auto">
      <div className="column pt-8 pb-20">
        <h1 className="flare text-3xl">
          {data?.length
            ? `${plural(data.length, "person", "people")} wrote to you for the first time`
            : "Nobody new is waiting"}
        </h1>
        <p className="mt-2 max-w-[58ch] text-lg text-pretty text-soft">
          {data?.length
            ? "Do you want to hear from them? They don't find out either way."
            : "When someone writes to you for the first time, their mail waits here until you let them in."}
        </p>
        <ul className="mt-6 border-t empty:hidden">
          {data?.map((sender) => (
            <li key={sender.address} className="border-b py-4">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                <button
                  type="button"
                  className="min-w-0 flex-1 basis-[16rem] rounded-sm text-left"
                  onClick={() => go("today", sender.threadId)}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate text-lg font-semibold">
                      {sender.name || sender.address}
                    </span>
                    <MailboxTag id={sender.mailboxId} className="shrink-0" />
                  </span>
                  <span className="block truncate text-sm text-soft">
                    {sender.address}, {recently(sender.lastMessageAt)}
                    {sender.mails > 1 && `, ${sender.mails} emails`}
                  </span>
                  <span className="mt-1.5 block truncate font-medium">{sender.subject}</span>
                  <span className="line-clamp-2 text-soft">{sender.snippet}</span>
                </button>
                <span className="flex shrink-0 items-center gap-1 pt-0.5">
                  <span className="flex">
                    <button
                      type="button"
                      className="btn btn-go rounded-r-none!"
                      disabled={decide.isPending}
                      onClick={() => say(sender, "in")}
                    >
                      Let in
                    </button>
                    <Choice
                      label={`Other ways to let ${sender.name || sender.address} in`}
                      className="btn btn-go ml-px rounded-l-none! px-2!"
                      items={[
                        ["Always to Read", () => say(sender, "read")],
                        ["Always to Rest", () => say(sender, "rest")],
                      ]}
                    />
                  </span>
                  <span className="flex">
                    <button
                      type="button"
                      className="btn btn-line rounded-r-none!"
                      disabled={decide.isPending}
                      onClick={() => say(sender, "out")}
                    >
                      No
                    </button>
                    <Choice
                      label="Other ways to say no"
                      className="btn btn-line rounded-l-none! border-l-0! px-2!"
                      items={[
                        [
                          `Nobody at ${sender.address.split("@").at(-1)}`,
                          () => say(sender, "place"),
                        ],
                      ]}
                    />
                  </span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <Side>
        <p className="px-10 pt-14 text-lg text-pretty text-soft max-wide:hidden">
          People you wrote to, colleagues, and receipts or codes come in by themselves.{" "}
          <button
            type="button"
            className="link text-ink"
            onClick={() => go("settings", "screener")}
          >
            Change who has to wait
          </button>
        </p>
      </Side>
    </div>
  );
}

function Choice({
  label,
  className,
  items,
}: {
  label: string;
  className: string;
  items: [string, () => void][];
}) {
  return (
    <Menu.Root>
      <Menu.Trigger className={className} aria-label={label}>
        <CaretDown size={11} weight="bold" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" collisionPadding={8} className="z-50">
          <Menu.Popup className="popup">
            {items.map(([name, run]) => (
              <Menu.Item key={name} className="popup-item" onClick={run}>
                {name}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
