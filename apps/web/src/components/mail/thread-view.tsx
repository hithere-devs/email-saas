import { Menu } from "@base-ui/react/menu";
import { ArrowLeft, CaretDown, CaretUp, DotsThree, Star } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { dayAndTime, personName, silence } from "@/lib/format";
import { lanes } from "@/lib/routes";
import { may } from "@/lib/team";
import { type FullThread, type Person, useTRPC } from "@/lib/trpc";
import { type Patch, useThreadActions } from "@/lib/use-thread-actions";
import { PersonCard } from "../features/people/card";
import { PeopleLinks } from "../features/people/person-link";
import { useDecide } from "../features/screener/decide";
import { TeamStrip } from "../features/team";
import { Act, Acts, Answer } from "./answer";
import { ConversationSkeleton, Messages, Wanted } from "./conversation";
import { Side, useDesk } from "./desk";
import { MailboxTag } from "./mailbox";
import { recipients } from "./recipients";
import { SnoozeMenu } from "./snooze-menu";

type Props = {
  id: string;
  position: { index: number; total: number } | null;
  numbers?: boolean;
  snoozing: boolean;
  onSnoozing: (open: boolean) => void;
  onBack: () => void;
  onStep: (by: 1 | -1) => void;
  onAct: (patch: Patch, message?: string) => void;
  /** Changes that finish with this conversation and move to the next one. */
  onFinish: (patch: Patch, message: string) => void;
  onAnswered: () => void;
};

export function ThreadView(props: Props) {
  const trpc = useTRPC();
  const { data, isPending, error, refetch } = useQuery(trpc.thread.queryOptions({ id: props.id }));
  if (isPending) return <ConversationSkeleton />;
  // A conversation that is gone says so. One that could not be refreshed stays readable.
  if (error && (!data || error.data?.httpStatus === 404))
    return (
      <div className="column grid justify-items-start gap-5 pt-16">
        <h1 className="flare text-3xl">{error.message}</h1>
        <span className="flex gap-2">
          <button type="button" className="btn btn-go" onClick={props.onBack}>
            Back to the list
          </button>
          <button type="button" className="btn btn-text" onClick={() => refetch()}>
            Try again
          </button>
        </span>
      </div>
    );
  return <Loaded thread={data} {...props} />;
}

function Loaded({
  thread,
  position,
  numbers,
  snoozing,
  onSnoozing,
  onBack,
  onStep,
  onAct,
  onFinish,
  onAnswered,
}: Props & { thread: FullThread }) {
  const { boxOf } = useDesk();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (thread.unread) onAct({ unread: false });
  }, [thread.unread, onAct]);
  const inInbox = thread.status === "inbox";
  const mayFile = may(boxOf(thread.mailboxId), "answer");
  const latest = thread.messages.at(-1);
  const wants = inInbox && (thread.lane === "reply" || thread.lane === "waiting");

  return (
    <article className="h-full overflow-y-auto">
      <div className="column flex items-center gap-1 pt-2">
        <button type="button" className="btn btn-text -ml-2.5 px-2.5" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" /> Back
          <span aria-hidden="true" className="key max-wide:hidden">
            Esc
          </span>
        </button>
        {position && (
          <span className="ml-auto flex items-center">
            <span className="pr-2 text-sm text-soft">
              {position.index + 1} of {position.total}
            </span>
            <button
              type="button"
              className="btn-icon"
              aria-label="Previous conversation"
              title="Previous (K)"
              disabled={position.index === 0}
              onClick={() => onStep(-1)}
            >
              <CaretUp size={15} />
            </button>
            <button
              type="button"
              className="btn-icon -mr-2"
              aria-label="Next conversation"
              title="Next (J)"
              disabled={position.index >= position.total - 1}
              onClick={() => onStep(1)}
            >
              <CaretDown size={15} />
            </button>
          </span>
        )}
      </div>
      <div className="column arrive pt-6 pb-16">
        <Wanted
          who={<PeopleLinks people={thread.people} />}
          tag={<MailboxTag id={thread.mailboxId} className="mr-2.5" />}
          subject={thread.subject}
          ask={wants ? thread.ask : null}
          dueAt={wants ? thread.dueAt : null}
          note={
            wants && thread.lane === "waiting" && latest
              ? `No answer ${silence(latest.sentAt)}`
              : undefined
          }
          summary={thread.summary}
        />
        {thread.labels.length > 0 && (
          <p className="mt-3 text-soft">
            {thread.labels.length > 1 ? "Labels" : "Label"}:{" "}
            <span className="font-medium text-ink">{thread.labels.join(", ")}</span>
          </p>
        )}
        <TeamStrip threadId={thread.id} mailboxId={thread.mailboxId} />
        <div className="mt-7">
          <Messages messages={thread.messages} />
        </div>
      </div>

      <Side>
        <div className="flex min-h-0 flex-col max-wide:max-h-[72dvh] wide:flex-1">
          <PersonCard people={thread.people} />
          <Answer
            thread={thread}
            choices={thread.choices}
            {...recipients(latest, boxOf(thread.mailboxId).address)}
            unfinished={thread.draft}
            numbers={numbers}
            onAnswered={onAnswered}
          />
          <Acts>
            {!mayFile ? null : inInbox ? (
              <>
                <Act
                  name="Done"
                  keys="E"
                  onClick={() => onFinish({ status: "done" }, "Marked done")}
                />
                <SnoozeMenu
                  open={snoozing}
                  onOpenChange={onSnoozing}
                  onPick={(until) =>
                    onFinish({ snoozedUntil: until }, `Snoozed until ${dayAndTime(until)}`)
                  }
                >
                  <Act name="Snooze" keys="H" />
                </SnoozeMenu>
              </>
            ) : (
              <Act
                name="Move back"
                onClick={() =>
                  onFinish({ status: "inbox", snoozedUntil: null }, "Moved back to your lanes")
                }
              />
            )}
            {mayFile && thread.status !== "trash" && (
              <Act
                name="Trash"
                keys="#"
                onClick={() => onFinish({ status: "trash" }, "Moved to trash")}
              />
            )}
            <button
              type="button"
              className="btn-icon ml-auto"
              aria-label={thread.starred ? "Remove the star" : "Star"}
              aria-pressed={thread.starred}
              title="Star (S)"
              onClick={() => onAct({ starred: !thread.starred })}
            >
              <Star size={17} weight={thread.starred ? "fill" : "regular"} />
            </button>
            <MoreMenu thread={thread} mayFile={mayFile} onFinish={onFinish} />
          </Acts>
        </div>
      </Side>
    </article>
  );
}

function MoreMenu({
  thread,
  mayFile,
  onFinish,
}: Pick<Props, "onFinish"> & { thread: FullThread; mayFile: boolean }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { ai } = useDesk();
  const again = useMutation(
    trpc.prepareAgain.mutationOptions({
      onSuccess: () => {
        toast("Autopilot will read this again in a moment");
        for (const key of [
          trpc.thread.pathKey(),
          trpc.threads.pathKey(),
          trpc.counts.pathKey(),
          trpc.today.pathKey(),
        ])
          queryClient.invalidateQueries({ queryKey: key });
      },
      onError: (error) => toast(error.message),
    }),
  );
  const decide = useDecide();
  const act = useThreadActions();
  const sender = thread.messages.findLast((m) => !m.outgoing)?.from;
  const block = ({ address, name }: Person) =>
    decide.mutate(
      { who: [address], name, mailboxId: thread.mailboxId, allow: false, old: true },
      {
        onSuccess: ({ moved }) => {
          toast(`${name || address} is blocked, and their mail is in the trash`, {
            duration: 8000,
            action: {
              label: "Undo",
              onClick: async () => {
                await decide.mutateAsync({
                  who: [address],
                  mailboxId: thread.mailboxId,
                  allow: true,
                });
                for (const status of ["inbox", "done"] as const) {
                  const ids = moved.filter((m) => m.status === status).map((m) => m.id);
                  if (ids.length) act(ids.slice(0, 200), { status });
                }
              },
            },
          });
          onFinish({}, "");
        },
      },
    );
  const unsubscribe = thread.messages.findLast((m) => m.unsubscribeUrl)?.unsubscribeUrl;
  return (
    <Menu.Root>
      <Menu.Trigger className="btn-icon" aria-label="More actions">
        <DotsThree size={20} weight="bold" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" collisionPadding={12} className="z-50">
          <Menu.Popup className="popup">
            <Menu.Item
              className="popup-item"
              onClick={() => onFinish({ unread: true }, "Marked unread")}
            >
              Mark unread
              <span aria-hidden="true" className="key ml-auto text-soft">
                U
              </span>
            </Menu.Item>
            {ai && mayFile && (
              <Menu.Item className="popup-item" onClick={() => again.mutate({ id: thread.id })}>
                Read again with AI
              </Menu.Item>
            )}
            {unsubscribe && /^https:/.test(unsubscribe) && (
              <Menu.Item
                className="popup-item"
                render={
                  <a href={unsubscribe} target="_blank" rel="noopener noreferrer">
                    Open the unsubscribe page
                  </a>
                }
              />
            )}
            {mayFile && sender && (
              <>
                <Menu.Separator className="my-1 border-t" />
                {thread.status === "spam" ? (
                  <Menu.Item
                    className="popup-item"
                    onClick={() =>
                      onFinish({ status: "inbox" }, "Not spam. Moved back to your lanes")
                    }
                  >
                    This is not spam
                  </Menu.Item>
                ) : (
                  <Menu.Item
                    className="popup-item"
                    onClick={() => onFinish({ status: "spam" }, "Moved to spam")}
                  >
                    This is spam
                  </Menu.Item>
                )}
                <Menu.Item className="popup-item" onClick={() => block(sender)}>
                  Block {personName(sender)}
                </Menu.Item>
              </>
            )}
            {mayFile && <Menu.Separator className="my-1 border-t" />}
            <Menu.Group hidden={!mayFile}>
              <Menu.GroupLabel className="px-2.5 py-1 text-sm text-soft">Move to</Menu.GroupLabel>
              {lanes
                .filter((lane) => lane.id !== thread.lane || thread.status !== "inbox")
                .map((lane) => (
                  <Menu.Item
                    key={lane.id}
                    className="popup-item"
                    onClick={() =>
                      onFinish(
                        { lane: lane.id, status: "inbox", snoozedUntil: null },
                        `Moved to ${lane.name}`,
                      )
                    }
                  >
                    {lane.name}
                  </Menu.Item>
                ))}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
