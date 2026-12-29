import { CaretDown, Copy, Trash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { coming, dayAndTime, plural } from "@/lib/format";
import { go } from "@/lib/routes";
import { withSignature } from "@/lib/signature";
import { may, roleNames, useRefreshTeam } from "@/lib/team";
import { type SharedBox, type TeamOverview, type TeamPerson, useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import {
  Editable,
  MoreChoices,
  Options,
  Setting,
  Stepper,
  Switch,
  SwitchSetting,
} from "../../mail/controls";
import { useDesk } from "../../mail/desk";
import { Dot } from "../../mail/mailbox";
import { Initials } from ".";

const roles = [
  ["read", "Can read"],
  ["answer", "Can answer"],
  ["manage", "Can manage"],
] as const;
type Role = (typeof roles)[number][0];
const roleText: Record<Role, string> = {
  read: "Sees the mail. Changes nothing for the others.",
  answer: "Also answers, files mail and gives conversations to people.",
  manage: "Also changes the settings of the mailbox and who works in it.",
};

const Heading = ({ children, text }: { children: React.ReactNode; text?: string }) => (
  <div className="mt-14 mb-5">
    <h2 className="flare text-2xl">{children}</h2>
    {text && <p className="mt-1.5 max-w-[62ch] text-pretty text-soft">{text}</p>}
  </div>
);

/** Small headings, so a long page can be found through. */
const Part = ({ children }: { children: React.ReactNode }) => (
  <h3 className="mt-10 mb-2 text-sm font-semibold text-soft">{children}</h3>
);

/** Saves something about shared mail and shows it everywhere. */
function useSave() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refresh = useRefreshTeam();
  return {
    onError: (error: { message: string }) => void toast(error.message),
    onSettled: () => {
      refresh();
      queryClient.invalidateQueries({ queryKey: trpc.mailboxes.queryKey() });
    },
  };
}

/** Everything that can be chosen about it. Shown under its switch, also while it is off. */
export function TeamSettings() {
  const trpc = useTRPC();
  const { feature } = useFeature("team");
  const { data } = useQuery(trpc.team.overview.queryOptions());
  const [chosen, setChosen] = useState<string | null>(null);
  if (!data || !feature) return null;
  const box = data.mailboxes.find((b) => b.id === chosen) ?? data.mailboxes[0];
  return (
    <>
      {feature.on ? (
        <Shared overview={data} />
      ) : (
        <Setting
          title="Mailboxes to share"
          text="Turn it on to choose them. Until you invite someone, nobody else sees anything."
        >
          {null}
        </Setting>
      )}
      {data.mailboxes.length > 1 && (
        <div className="mt-14 flex flex-wrap gap-1.5">
          <Options
            label="Which mailbox to set up"
            options={data.mailboxes.map((b) => [b.id, b.label || b.address] as const)}
            value={box?.id ?? ""}
            onChange={setChosen}
          />
        </div>
      )}
      {box && <Box key={box.id} box={box} overview={data} />}
      <Personal />
    </>
  );
}

function Shared({ overview }: { overview: TeamOverview }) {
  const trpc = useTRPC();
  const { boxes } = useDesk();
  const save = useSave();
  const [stopping, setStopping] = useState<string | null>(null);
  const share = useMutation(trpc.team.share.mutationOptions(save));
  const unshare = useMutation(trpc.team.unshare.mutationOptions(save));
  const own = boxes.filter((box) => box.right === "own");
  if (!own.length) return null;
  return (
    <>
      <h2 className="text-lg font-semibold">Mailboxes to share</h2>
      <p className="mt-0.5 max-w-[62ch] text-pretty text-soft">
        Sharing one shows it to nobody yet. That takes an invitation. Your sign-in, your other
        mailboxes and your agent always stay yours.
      </p>
      <ul className="mt-3 mb-2 border-t">
        {own.map((box) => {
          const shared = overview.mailboxes.find((b) => b.id === box.id);
          const others = (shared?.people.length ?? 1) - 1;
          return (
            <li key={box.id} className="border-b py-3">
              <div className="flex items-center gap-3">
                <Dot box={box} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-lg font-semibold">{box.label}</span>
                  <span className="block truncate text-soft">
                    {box.address}
                    {shared &&
                      `. ${others ? `With ${plural(others, "other person", "other people")}` : "Only you so far"}`}
                  </span>
                </span>
                <Switch
                  label={`Share ${box.label}`}
                  on={Boolean(shared)}
                  onChange={(on) =>
                    on
                      ? share.mutate({ mailboxId: box.id })
                      : others
                        ? setStopping(box.id)
                        : unshare.mutate({ mailboxId: box.id })
                  }
                />
              </div>
              {stopping === box.id && shared && (
                <div className="mt-2">
                  <p className="text-pretty">
                    {plural(others, "person", "people")} will lose access, and who had what is
                    forgotten. To only pause, turn the whole feature off at the top.
                  </p>
                  <span className="mt-2 flex flex-wrap gap-1">
                    <button
                      type="button"
                      className="btn btn-go"
                      onClick={() => {
                        setStopping(null);
                        unshare.mutate({ mailboxId: box.id });
                      }}
                    >
                      Stop sharing {box.label}
                    </button>
                    <button
                      type="button"
                      className="btn btn-text"
                      onClick={() => setStopping(null)}
                    >
                      Keep it shared
                    </button>
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Box({ box, overview }: { box: SharedBox; overview: TeamOverview }) {
  const manage = may(box, "manage");
  return (
    <>
      <Heading
        text={
          box.ownerName
            ? `Shared by ${box.ownerName}. You: ${roleNames[box.right].toLowerCase()}.`
            : undefined
        }
      >
        {box.label || box.address}
      </Heading>
      <People box={box} me={overview.me} />
      {manage && <Invite box={box} overview={overview} />}
      <You box={box} me={overview.me} />
      {manage && (
        <MoreChoices title="How you work together here">
          <Agreed box={box} />
        </MoreChoices>
      )}
    </>
  );
}

function RoleSelect({
  value,
  label,
  onChange,
}: {
  value: Role;
  label: string;
  onChange: (role: Role) => void;
}) {
  return (
    <span className="relative inline-flex shrink-0 items-center">
      <select
        aria-label={label}
        className="h-11 cursor-pointer appearance-none rounded-md bg-transparent pr-7 pl-3 font-medium hover:bg-hover wide:h-9"
        value={value}
        onChange={(event) => onChange(event.target.value as Role)}
      >
        {roles.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <CaretDown
        size={11}
        weight="bold"
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 text-soft"
      />
    </span>
  );
}

function People({ box, me }: { box: SharedBox; me: string }) {
  const trpc = useTRPC();
  const save = useSave();
  const [removing, setRemoving] = useState<string | null>(null);
  const update = useMutation(trpc.team.updatePerson.mutationOptions(save));
  const remove = useMutation(
    trpc.team.removePerson.mutationOptions({
      ...save,
      onSuccess: (_data, { userId }) => {
        // Without this mailbox there may be nothing left to look at.
        if (userId === me) window.location.assign("/mail");
      },
    }),
  );
  const manage = may(box, "manage");
  const detail = (p: TeamPerson) =>
    [
      p.email,
      p.awayUntil && p.awayUntil > new Date() && `away until ${dayAndTime(p.awayUntil)}`,
      !p.takes && p.role !== "read" && "gets no mail handed out",
    ]
      .filter(Boolean)
      .join(", ");
  return (
    <>
      <h3 className="mb-2 text-sm font-semibold text-soft">People</h3>
      <ul className="border-t">
        {box.people.map((p) => (
          <li key={p.id} className="border-b py-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Initials name={p.name} me={p.id === me} />
              <span className="min-w-0 flex-1 basis-40">
                <span className="block truncate text-lg font-semibold">
                  {p.name}
                  {p.id === me && <span className="font-normal text-soft"> (you)</span>}
                </span>
                {detail(p) && <span className="block truncate text-soft">{detail(p)}</span>}
              </span>
              {p.role === "own" || !manage || p.id === me ? (
                <span className="px-3 text-soft">{roleNames[p.role]}</span>
              ) : (
                <RoleSelect
                  label={`What ${p.name} can do`}
                  value={p.role}
                  onChange={(role) => update.mutate({ mailboxId: box.id, userId: p.id, role })}
                />
              )}
              {p.role !== "own" && (manage || p.id === me) && (
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={p.id === me ? "Leave this mailbox" : `Take ${p.name} out`}
                  title={p.id === me ? "Leave this mailbox" : `Take ${p.name} out`}
                  onClick={() => setRemoving(p.id)}
                >
                  <Trash size={16} />
                </button>
              )}
            </div>
            {removing === p.id && (
              <div className="mt-2">
                <p className="text-pretty">
                  {p.id === me
                    ? "You lose access at once. Someone has to invite you again to come back."
                    : `${p.name} loses access at once. What they had goes back to nobody, and answers that have not left stay here.`}
                </p>
                <span className="mt-2 flex flex-wrap gap-1">
                  <button
                    type="button"
                    className="btn btn-go"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ mailboxId: box.id, userId: p.id })}
                  >
                    {p.id === me ? "Leave" : `Take ${p.name} out`}
                  </button>
                  <button type="button" className="btn btn-text" onClick={() => setRemoving(null)}>
                    Not now
                  </button>
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

const days = [
  [1, "1 day"],
  [3, "3 days"],
  [7, "7 days"],
  [30, "30 days"],
] as const;

/** Makes a link that works once. It is never sent by itself. */
function Invite({ box, overview }: { box: SharedBox; overview: TeamOverview }) {
  const trpc = useTRPC();
  const { open, sender } = useDesk();
  const { feature, set } = useFeature("team");
  const save = useSave();
  const [role, setRole] = useState<Role>("answer");
  const [address, setAddress] = useState("");
  const others = overview.mailboxes.filter((b) => b.id !== box.id && may(b, "manage"));
  const [also, setAlso] = useState<string[]>([]);
  const inviteDays = feature?.settings.inviteDays ?? 7;
  const invite = useMutation(trpc.team.invite.mutationOptions(save));
  const revoke = useMutation(trpc.team.revokeInvite.mutationOptions(save));
  const waiting = overview.invites.filter((i) => i.mailboxIds.includes(box.id));
  const labels = (ids: string[]) =>
    overview.mailboxes
      .filter((b) => ids.includes(b.id))
      .map((b) => b.label || b.address)
      .join(", ");
  const make = () =>
    invite.mutate({
      mailboxIds: [box.id, ...also],
      role,
      address: address.trim() || null,
      days: inviteDays,
    });
  return (
    <>
      <Part>Invite someone</Part>
      <div className="grid gap-4 border-t py-5">
        <Options label="What they can do" options={roles} value={role} onChange={setRole} />
        <p className="-mt-2 text-soft">{roleText[role]}</p>
        {others.length > 0 && (
          <fieldset>
            <legend className="mb-1 font-semibold">Also into</legend>
            <div className="flex flex-wrap gap-x-5">
              {others.map((b) => (
                <label key={b.id} className="flex min-h-11 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-go"
                    checked={also.includes(b.id)}
                    onChange={(event) =>
                      setAlso(
                        event.target.checked ? [...also, b.id] : also.filter((id) => id !== b.id),
                      )
                    }
                  />
                  {b.label || b.address}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <label className="grid max-w-[26rem] gap-1.5 font-semibold">
          Only for this address
          <input
            type="email"
            className="input font-normal"
            placeholder="Anyone with the link, when empty"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
        <div>
          <p className="mb-1.5 font-semibold">Works for</p>
          <Options
            label="How long it works"
            options={days}
            value={inviteDays as 7}
            onChange={(next) => set({ inviteDays: next })}
          />
        </div>
        <button
          type="button"
          className="btn btn-go justify-self-start"
          disabled={invite.isPending}
          onClick={make}
        >
          Make a link
        </button>
        {invite.data && (
          <div className="rounded-lg border p-3.5" role="status">
            <p className="text-pretty">
              <span className="font-semibold">This link lets one person in, once.</span> It works
              until {coming(invite.data.expiresAt).replace(/^on /, "")} and is shown only now.
              Nothing was sent.
            </p>
            <input
              readOnly
              aria-label="The link"
              className="input mt-2.5 wide:text-base!"
              value={invite.data.link}
              onFocus={(event) => event.target.select()}
            />
            <span className="mt-2.5 flex flex-wrap gap-1">
              <button
                type="button"
                className="btn btn-go"
                onClick={() =>
                  navigator.clipboard.writeText(invite.data?.link ?? "").then(
                    () => toast("Copied"),
                    () => toast("Copying did not work. Select the link instead."),
                  )
                }
              >
                <Copy size={16} aria-hidden="true" /> Copy it
              </button>
              <button
                type="button"
                className="btn btn-line"
                onClick={() =>
                  open({
                    kind: "write",
                    draft: {
                      id: crypto.randomUUID(),
                      mailboxId: sender.id,
                      threadId: null,
                      to: address.trim() ? [{ name: "", address: address.trim() }] : [],
                      cc: [],
                      bcc: [],
                      subject: `Join me in ${box.label || box.address}`,
                      html: withSignature(
                        `<p>Hi,</p><p>With this link you can work with me in the mailbox ${box.address}:</p><p><a href="${invite.data?.link}">${invite.data?.link}</a></p><p>It works once.</p>`,
                        sender.signature,
                      ),
                      // A link that lets someone in is not one to count clicks on.
                      track: false,
                      files: [],
                    },
                  })
                }
              >
                Write a mail with it
              </button>
            </span>
          </div>
        )}
        {invite.isError && (
          <p role="alert" className="font-medium text-ember">
            {invite.error.message}
          </p>
        )}
      </div>
      {waiting.length > 0 && (
        <ul className="border-t">
          {waiting.map((i) => (
            <li key={i.id} className="flex items-center gap-3 border-b py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">
                  {i.address ?? "Anyone with the link"}
                </span>
                <span className="block text-soft">
                  {roleNames[i.role]}
                  {i.mailboxIds.length > 1 && `, ${labels(i.mailboxIds)}`}. Works until{" "}
                  {coming(i.expiresAt).replace(/^on /, "")}. Made by {i.by}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-text"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate({ id: i.id })}
              >
                Withdraw
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const weekdays = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;
const hourName = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

function Hour({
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
      className="h-11 cursor-pointer rounded-md border border-soft bg-transparent px-2 font-semibold wide:h-9"
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((hour) => (
        <option key={hour} value={hour}>
          {hourName(hour)}
        </option>
      ))}
    </select>
  );
}

const inDays = (n: number) => {
  const date = new Date();
  date.setDate(date.getDate() + n);
  return date;
};
const asField = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** What each person decides about themselves in this mailbox. */
function You({ box, me }: { box: SharedBox; me: string }) {
  const trpc = useTRPC();
  const { mutate, mutateAsync } = useMutation(trpc.team.updateMe.mutationOptions(useSave()));
  const person = box.people.find((p) => p.id === me);
  if (!person?.mine) return null;
  const set = (patch: Omit<Parameters<typeof mutate>[0], "mailboxId">) =>
    mutate({ mailboxId: box.id, ...patch });
  const { hours, awayUntil } = person;
  const away = awayUntil && awayUntil > new Date() ? awayUntil : null;
  const answers = may(box, "answer");
  return (
    <>
      <Part>You in this mailbox</Part>
      <Setting title="Your name" text="What the others see here, and the name on your answers.">
        <Editable
          label="Your name"
          oneLine
          maxLength={60}
          value={person.mine.name || person.name}
          onSave={(name) => mutateAsync({ mailboxId: box.id, name })}
        />
      </Setting>
      {answers && box.settings.signatures === "person" && (
        <Setting title="Your signature" text="Under your answers from this mailbox." below>
          <Editable
            label="Your signature"
            value={person.mine.signature}
            maxLength={1000}
            placeholder={person.name}
            onSave={(signature) => mutateAsync({ mailboxId: box.id, signature })}
          />
        </Setting>
      )}
      {answers && (
        <>
          <Setting
            title="Away"
            text={
              away
                ? `Until ${dayAndTime(away)}. You get no new mail, and no reminders.`
                : "While you are away you get no new mail, and no reminders."
            }
          >
            <span className="flex flex-wrap items-center gap-2">
              {away && (
                <input
                  type="date"
                  aria-label="Away until"
                  className="input w-auto!"
                  value={asField(away)}
                  min={asField(inDays(1))}
                  onChange={(event) => {
                    const until = new Date(`${event.target.value}T08:00`);
                    if (until > new Date()) set({ awayUntil: until });
                  }}
                />
              )}
              <Switch
                label="Away"
                on={Boolean(away)}
                onChange={(on) => {
                  const until = inDays(7);
                  until.setHours(8, 0, 0, 0);
                  set({ awayUntil: on ? until : null });
                }}
              />
            </span>
          </Setting>
          <SwitchSetting
            title="Gets mail handed out"
            text="Off, you only have what you take yourself or someone gives you."
            on={person.takes}
            onChange={(takes) => set({ takes })}
          />
          <SwitchSetting
            title="Only during my hours"
            text="New mail is handed to you while you work, on the clock of your own time zone."
            on={Boolean(hours)}
            onChange={(on) =>
              set({ hours: on ? { days: [1, 2, 3, 4, 5], from: 9, to: 17 } : null })
            }
          />
          {hours && (
            <div className="-mt-1 mb-5 grid gap-3">
              <fieldset className="flex flex-wrap gap-1.5">
                <legend className="sr-only">Days you work</legend>
                {weekdays.map(([day, name]) => {
                  const on = hours.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={on}
                      className={`btn px-3! ${on ? "btn-go" : "btn-line"}`}
                      onClick={() =>
                        set({
                          hours: {
                            ...hours,
                            days: on ? hours.days.filter((d) => d !== day) : [...hours.days, day],
                          },
                        })
                      }
                    >
                      {name}
                    </button>
                  );
                })}
              </fieldset>
              <span className="flex items-center gap-2 text-lg">
                From
                <Hour
                  label="From"
                  value={hours.from}
                  from={0}
                  to={23}
                  onChange={(from) =>
                    set({ hours: { ...hours, from, to: Math.max(hours.to, from + 1) } })
                  }
                />
                to
                <Hour
                  label="To"
                  value={hours.to}
                  from={hours.from + 1}
                  to={24}
                  onChange={(to) => set({ hours: { ...hours, to } })}
                />
              </span>
            </div>
          )}
        </>
      )}
    </>
  );
}

type Agreement = SharedBox["settings"];

/** What holds for everyone in this mailbox. */
function Agreed({ box }: { box: SharedBox }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const save = useSave();
  const key = trpc.team.overview.queryKey();
  const { mutate, mutateAsync } = useMutation(
    trpc.team.updateShare.mutationOptions({
      ...save,
      // The screen changes at once. It is asked for again after saving, also when that failed.
      onMutate: async ({ settings }) => {
        await queryClient.cancelQueries({ queryKey: key });
        queryClient.setQueryData(
          key,
          (now) =>
            now && {
              ...now,
              mailboxes: now.mailboxes.map((b) =>
                b.id === box.id ? { ...b, settings: { ...b.settings, ...settings } } : b,
              ),
            },
        );
      },
    }),
  );
  const handOut = useMutation(
    trpc.team.handOutNow.mutationOptions({
      ...save,
      onSuccess: ({ given }) =>
        void toast(
          given ? `Handed out ${plural(given, "conversation")}` : "There was nothing to hand out",
        ),
    }),
  );
  const s = box.settings;
  const set = (settings: Partial<Agreement>) => mutate({ mailboxId: box.id, settings });
  const answering = box.people.filter((p) => p.role !== "read");
  return (
    <>
      <Part>Answers</Part>
      <Setting title="The name on answers" text={`"${box.label}" is the mailbox itself.`} below>
        <Options
          label="The name on answers"
          options={
            [
              ["mailbox", "The mailbox"],
              ["person", "Whoever writes"],
              ["both", "Both, like Ana (Support)"],
            ] as const
          }
          value={s.names}
          onChange={(names) => set({ names })}
        />
      </Setting>
      <Setting title="Signature" text="One for everyone, or each person their own.">
        <Options
          label="Signature"
          options={
            [
              ["mailbox", "One for all"],
              ["person", "Each their own"],
            ] as const
          }
          value={s.signatures}
          onChange={(signatures) => set({ signatures })}
        />
      </Setting>
      <SwitchSetting
        title="A second person says yes first"
        text="Mail from people who can answer waits until someone else has read it. People who manage the mailbox send right away."
        on={s.approval}
        onChange={(approval) => set({ approval })}
      />
      {s.approval && (
        <Setting title="Who can say yes">
          <Options
            label="Who can say yes"
            options={
              [
                ["managers", "Who manages it"],
                ["anyone", "Anyone who can answer"],
              ] as const
            }
            value={s.approvers}
            onChange={(approvers) => set({ approvers })}
          />
        </Setting>
      )}

      <Part>Working together</Part>
      <Setting
        title="Read and starred"
        text="Apart, mail stays new for you until you have read it yourself."
      >
        <Options
          label="Read and starred"
          options={
            [
              ["person", "For each person"],
              ["shared", "One for all"],
            ] as const
          }
          value={s.reads}
          onChange={(reads) => set({ reads })}
        />
      </Setting>
      <SwitchSetting
        title="Warn before a second answer"
        text="When someone else is writing one, or has just answered."
        on={s.warn}
        onChange={(warn) => set({ warn })}
      />
      {s.warn && (
        <Setting title="Just answered means the last">
          <Stepper
            label="Minutes that count as just answered"
            value={s.warnMinutes}
            min={1}
            max={120}
            unit={["minute", "minutes"]}
            onChange={(warnMinutes) => set({ warnMinutes })}
          />
        </Setting>
      )}
      <SwitchSetting
        title="Whoever answers first has it"
        text="Only when nobody has the conversation yet."
        on={s.takeOnAnswer}
        onChange={(takeOnAnswer) => set({ takeOnAnswer })}
      />
      <Setting title="After an answer, a conversation is" below>
        <Options
          label="After an answer"
          options={
            [
              ["sort", "Sorted as usual"],
              ["waiting", "Waiting"],
              ["closed", "Closed"],
            ] as const
          }
          value={s.afterAnswer}
          onChange={(afterAnswer) => set({ afterAnswer })}
        />
      </Setting>
      <SwitchSetting
        title="People who can only read may write notes"
        text="Notes never leave this app either way."
        on={s.readersNote}
        onChange={(readersNote) => set({ readersNote })}
      />

      <Part>Handing out new mail</Part>
      <Setting
        title="Who gets it"
        text={
          s.hand === "off"
            ? "It stays with nobody until someone takes it, or a line below names someone."
            : s.hand === "turn"
              ? "One after the other, whoever is at work."
              : "Whoever has the least open, and is at work."
        }
        below
      >
        <Options
          label="Who gets new mail"
          options={
            [
              ["off", "People take it"],
              ["turn", "In turn"],
              ["least", "Who has the least"],
            ] as const
          }
          value={s.hand}
          onChange={(hand) => set({ hand })}
        />
      </Setting>
      <Rules
        rules={s.rules}
        people={answering}
        onSave={(rules) => mutateAsync({ mailboxId: box.id, settings: { rules } })}
      />
      {(s.hand !== "off" || s.rules.length > 0) && (
        <>
          <Setting
            title="Which mail"
            text="Newsletters and notices from programs are never handed out."
          >
            <Options
              label="Which mail is handed out"
              options={
                [
                  ["reply", "What needs an answer"],
                  ["all", "Everything people write"],
                ] as const
              }
              value={s.handWhat}
              onChange={(handWhat) => set({ handWhat })}
            />
          </Setting>
          {s.hand !== "off" && (
            <Setting title="When nobody is at work">
              <Options
                label="When nobody is at work"
                options={
                  [
                    ["wait", "Wait for someone"],
                    ["anyway", "Give it anyway"],
                  ] as const
                }
                value={s.outside}
                onChange={(outside) => set({ outside })}
              />
            </Setting>
          )}
          <SwitchSetting
            title="Cover for people who are away"
            text="New mail in their conversations goes to someone else."
            on={s.cover}
            onChange={(cover) => set({ cover })}
          />
          <Setting
            title="Mail that is already here"
            text="Only new mail is handed out by itself. This also hands out what nobody has now."
          >
            <button
              type="button"
              className="btn btn-line"
              disabled={handOut.isPending}
              onClick={() => handOut.mutate({ mailboxId: box.id })}
            >
              Hand it out now
            </button>
          </Setting>
        </>
      )}

      <Part>Mail that waits too long</Part>
      <Setting title="Too long is after" text="Counted from the last mail that needs an answer.">
        <Hours
          label="Too long is after"
          value={s.lateHours}
          choices={[1, 2, 4, 8, 24, 48, 72]}
          onChange={(lateHours) => set({ lateHours })}
        />
      </Setting>
      <SwitchSetting
        title="Count the weekend"
        text="Off, what comes in on Friday evening is not late on Monday."
        on={s.countWeekends}
        onChange={(countWeekends) => set({ countWeekends })}
      />
      <SwitchSetting
        title="Remind people"
        text="First whoever has it, or everyone when nobody does. Reminders go to phones, so each person turns those on for themselves."
        on={s.remind}
        onChange={(remind) => set({ remind })}
      />
      {s.remind && (
        <Setting title="Tell everyone if it still waits" text="That much later.">
          <Hours
            label="Tell everyone after"
            value={s.everyoneHours}
            choices={[0, 2, 4, 8, 24, 48]}
            onChange={(everyoneHours) => set({ everyoneHours })}
          />
        </Setting>
      )}
    </>
  );
}

function Hours({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: number;
  choices: number[];
  onChange: (hours: number) => void;
}) {
  const name = (hours: number) =>
    !hours ? "Never" : hours % 24 || !hours ? plural(hours, "hour") : plural(hours / 24, "day");
  // A number that was chosen some other way still shows.
  const all = [...new Set([...choices, value])].sort((a, b) => a - b);
  return (
    <select
      aria-label={label}
      className="h-11 cursor-pointer rounded-md border border-soft bg-transparent px-3 text-lg font-semibold wide:h-10"
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {all.map((hours) => (
        <option key={hours} value={hours}>
          {name(hours)}
        </option>
      ))}
    </select>
  );
}

const kinds = [
  ["from", "From"],
  ["to", "Sent to"],
  ["words", "With the words"],
] as const;
const examples = {
  from: "maya@x.com or x.com",
  to: "billing@ or a whole address",
  words: "invoice",
};

/** Lines that name who gets which mail. The first one that fits counts. */
function Rules({
  rules,
  people,
  onSave,
}: {
  rules: Agreement["rules"];
  people: TeamPerson[];
  onSave: (rules: Agreement["rules"]) => Promise<unknown>;
}) {
  const [kind, setKind] = useState<(typeof kinds)[number][0]>("from");
  const [value, setValue] = useState("");
  const [userId, setUserId] = useState(people[0]?.id ?? "");
  const ready = value.trim() && userId;
  const add = () => {
    if (!ready) return;
    onSave([...rules, { kind, value: value.trim().replace(/@$/, ""), userId }]).then(
      () => setValue(""),
      () => {},
    );
  };
  const select = "input w-auto! cursor-pointer";
  return (
    <Setting
      title="Certain mail to certain people"
      text="The first line that fits counts, before anything is handed out in turn."
      below
    >
      {rules.length > 0 && (
        <ol className="mb-4 border-t">
          {rules.map((rule, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: two lines can be the same
              key={i}
              className="flex items-center gap-2 border-b py-1.5"
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {kinds.find(([id]) => id === rule.kind)?.[1]}{" "}
                <span className="font-semibold">{rule.value}</span>, to{" "}
                <span className="font-semibold">
                  {people.find((p) => p.id === rule.userId)?.name ?? "someone who left"}
                </span>
              </span>
              <button
                type="button"
                className="btn-icon"
                aria-label={`Remove the line about ${rule.value}`}
                onClick={() => onSave(rules.filter((_, at) => at !== i)).catch(() => {})}
              >
                <Trash size={16} />
              </button>
            </li>
          ))}
        </ol>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <select
          aria-label="What fits"
          className={select}
          value={kind}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        >
          {kinds.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <input
          aria-label="Address or words"
          className="input min-w-0 flex-1 basis-44"
          placeholder={examples[kind]}
          maxLength={200}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <span className="flex items-center gap-2">
          to
          <select
            aria-label="Who gets it"
            className={select}
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
          >
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </span>
        <button type="submit" className="btn btn-line" disabled={!ready}>
          Add this line
        </button>
      </form>
    </Setting>
  );
}

const news = [
  ["tellGiven", "Someone gives you a conversation"],
  ["tellMine", "New mail in a conversation you have"],
  ["tellMentions", "A note names you"],
  ["tellLate", "Mail has waited too long"],
  ["tellApprovals", "An answer waits for your yes, or came back to you"],
  ["tellNobody", "New mail that nobody has yet"],
] as const;

/** What each person chooses for themselves, for all shared mailboxes. */
function Personal() {
  const { feature, set } = useFeature("team");
  const phone = useFeature("phone").feature;
  if (!feature) return null;
  const { settings } = feature;
  return (
    <>
      <Heading text="Only for you, in every shared mailbox.">How it works for you</Heading>
      <Setting title="Today asks you about" below>
        <Options
          label="Today asks you about"
          options={
            [
              ["open", "Yours, and what nobody has"],
              ["mine", "Only yours"],
              ["all", "Everything"],
            ] as const
          }
          value={settings.today}
          onChange={(today) => set({ today })}
        />
      </Setting>
      <Setting title="The page starts with" below>
        <Options
          label="The page starts with"
          options={
            [
              ["mine", "Mine"],
              ["nobody", "Nobody's"],
              ["all", "Everyone's"],
              ["late", "Waiting too long"],
            ] as const
          }
          value={settings.firstTab as "mine"}
          onChange={(firstTab) => set({ firstTab })}
        />
      </Setting>
      <SwitchSetting
        title="Initials in lists"
        text="Shows who has a conversation, next to its time."
        on={settings.showHolder}
        onChange={(showHolder) => set({ showHolder })}
      />
      <SwitchSetting
        title="Show the others what I'm reading"
        text="While you write an answer they always see it, so nobody answers twice."
        on={settings.showReading}
        onChange={(showReading) => set({ showReading })}
      />
      <Setting
        title="Tell me on my phone when"
        text={
          phone?.on ? undefined : (
            <>
              Notifications are off.{" "}
              <button type="button" className="link" onClick={() => go("settings", "phone")}>
                Turn them on first
              </button>
            </>
          )
        }
        below
      >
        <ul className="border-t">
          {news.map(([key, name]) => (
            <li key={key} className="flex min-h-12 items-center gap-4 border-b">
              <span className="min-w-0 flex-1">{name}</span>
              <Switch label={name} on={settings[key]} onChange={(on) => set({ [key]: on })} />
            </li>
          ))}
        </ul>
      </Setting>
    </>
  );
}
