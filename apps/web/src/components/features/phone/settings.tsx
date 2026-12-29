import { DeviceMobile, Laptop, Trash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { recently } from "@/lib/format";
import { forgetMail, keepsMail, setKeepsMail } from "@/lib/keep-mail";
import {
  agreeToPush,
  canNotify,
  isApple,
  isInstalled,
  NotAllowed,
  rememberDevice,
  stopPush,
  thisDevice,
  useInstall,
} from "@/lib/phone";
import { type Features, useTRPC, useTRPCClient } from "@/lib/trpc";
import { useFeature, useFeatures } from "@/lib/use-features";
import { MoreChoices, Options, Setting, SwitchSetting } from "../../mail/controls";
import { useDesk } from "../../mail/desk";
import { Dot } from "../../mail/mailbox";

type Settings = Features["phone"]["settings"];

const Group = ({ children }: { children: string }) => (
  <h2 className="flare mt-12 mb-4 text-2xl first:mt-0">{children}</h2>
);

export function PhoneSettings() {
  const { feature, set } = useFeature("phone");
  const features = useFeatures();
  const { boxes } = useDesk();
  if (!feature || !features) return null;
  const s = feature.settings;
  const more = (
    [
      ["followups", "Follow-ups", "When one waits for your yes."],
      ["promises", "Promises", "When something you promised is nearly due."],
      ["calendar", "Calendar", "Before something starts, and when someone answers an invitation."],
      ["team", "Shared mailboxes", "When something is given to you or waits too long."],
      ["health", "Sender health", "When something starts to keep your mail from arriving."],
    ] as const
  ).filter(([id]) => features[id].on);
  return (
    <>
      <Install />
      <Devices on={feature.on} />

      <Group>What it tells you</Group>
      <Setting
        title="New mail"
        text="With AI connected it waits until the mail has been read, so a newsletter never sounds like a question."
        below
      >
        <Choices<Settings["mail"]>
          label="New mail"
          value={s.mail}
          onChange={(mail) => set({ mail })}
          options={[
            ["needs", "Only what needs an answer"],
            ["known", "Also mail from people you write with"],
            ["most", "Everything except newsletters and offers"],
            ["every", "Everything"],
            ["off", "Nothing"],
          ]}
        />
      </Setting>
      <SwitchSetting
        title="Important news"
        text="A failed payment, a changed flight, a security alert."
        on={s.notices}
        onChange={(notices) => set({ notices })}
      />
      <Setting
        title="When your mail is opened"
        text="Clicks on a link are told the first time too."
      >
        <Options<Settings["opened"]>
          label="When your mail is opened"
          options={[
            ["first", "The first time"],
            ["all", "Every time"],
            ["off", "Never"],
          ]}
          value={s.opened}
          onChange={(opened) => set({ opened })}
        />
      </Setting>
      <SwitchSetting
        title="The agent"
        text="When a task needs your answer, and when it is finished."
        on={s.agent}
        onChange={(agent) => set({ agent })}
      />
      {more.map(([id, title, text]) => (
        <SwitchSetting
          key={id}
          title={title}
          text={text}
          on={s[id]}
          onChange={(on) => set({ [id]: on })}
        />
      ))}
      <SwitchSetting
        title="Your day in the morning"
        text="One notification with what needs you, what is due and what to follow up."
        on={s.overview}
        onChange={(overview) => set({ overview })}
      />
      {s.overview && (
        <Setting title="When the day starts">
          <Hour
            label="When the day starts"
            value={s.overviewAt}
            onChange={(overviewAt) => set({ overviewAt })}
          />
        </Setting>
      )}
      {boxes.length > 1 && (
        <Setting
          title="From these mailboxes"
          text="Leave one out to never hear about its mail."
          below
        >
          <div className="flex flex-wrap gap-1.5">
            {boxes.map((box) => {
              const heard = !s.muted.includes(box.id);
              return (
                <button
                  key={box.id}
                  type="button"
                  aria-pressed={heard}
                  className={`btn ${heard ? "btn-go" : "btn-line"}`}
                  onClick={() =>
                    set({
                      muted: heard ? [...s.muted, box.id] : s.muted.filter((id) => id !== box.id),
                    })
                  }
                >
                  <Dot box={box} /> {box.label}
                </button>
              );
            })}
          </div>
        </Setting>
      )}

      <Group>When it stays quiet</Group>
      <SwitchSetting
        title="Quiet hours"
        text="No notifications during these hours, on your own clock."
        on={s.quiet}
        onChange={(quiet) => set({ quiet })}
      />
      {s.quiet && (
        <Setting title="From and to">
          <span className="flex items-center gap-2 text-lg">
            <Hour label="From" value={s.quietFrom} onChange={(quietFrom) => set({ quietFrom })} />
            to
            <Hour label="To" value={s.quietTo} onChange={(quietTo) => set({ quietTo })} />
          </span>
        </Setting>
      )}
      <SwitchSetting
        title="Quiet weekends"
        text="Nothing on Saturday and Sunday."
        on={s.quietWeekends}
        onChange={(quietWeekends) => set({ quietWeekends })}
      />
      {(s.quiet || s.quietWeekends) && (
        <>
          <Setting title="What came in the meantime">
            <Options<Settings["afterQuiet"]>
              label="What came in the meantime"
              options={[
                ["together", "Tell me once, afterwards"],
                ["never", "Don't tell me"],
              ]}
              value={s.afterQuiet}
              onChange={(afterQuiet) => set({ afterQuiet })}
            />
          </Setting>
          <Always value={s.always} onSave={(always) => set({ always })} />
        </>
      )}

      <MoreChoices>
        <Group>How it looks</Group>
        <Setting title="On a locked screen" text="How much others could read over your shoulder.">
          <Options<Settings["show"]>
            label="On a locked screen"
            options={[
              ["all", "What it is about"],
              ["sender", "Only who"],
              ["nothing", "Only that there is mail"],
            ]}
            value={s.show}
            onChange={(show) => set({ show })}
          />
        </Setting>
        <Setting title="Buttons under it" text="Up to two. They work without opening the app.">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["done", "Done"],
                ["snooze", "Until tomorrow"],
                ["read", "Mark read"],
              ] as const
            ).map(([id, name]) => {
              const on = s.buttons.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={on}
                  className={`btn ${on ? "btn-go" : "btn-line"}`}
                  disabled={!on && s.buttons.length >= 2}
                  onClick={() =>
                    set({ buttons: on ? s.buttons.filter((b) => b !== id) : [...s.buttons, id] })
                  }
                >
                  {name}
                </button>
              );
            })}
          </div>
        </Setting>
        <SwitchSetting
          title="A number on the icon"
          text="How many conversations wait for your answer. Android shows a dot instead."
          on={s.badge}
          onChange={(badge) => set({ badge })}
        />

        <Group>Using it with your thumb</Group>
        {(
          [
            ["swipeRight", "Swipe a conversation to the right"],
            ["swipeLeft", "Swipe a conversation to the left"],
          ] as const
        ).map(([key, title]) => (
          <Setting key={key} title={title}>
            <Pick<Settings["swipeRight"]>
              label={title}
              value={s[key]}
              onChange={(value) => set({ [key]: value })}
              options={[
                ["done", "Done"],
                ["snooze", "Snooze until tomorrow"],
                ["trash", "Trash"],
                ["star", "Star"],
                ["unread", "Read or unread"],
                ["off", "Nothing"],
              ]}
            />
          </Setting>
        ))}
        <Setting title="The free place in the bar" text="Beside Today, Mail and Write.">
          <Pick<Settings["barPlace"]>
            label="The free place in the bar"
            value={s.barPlace}
            onChange={(barPlace) => set({ barPlace })}
            options={(
              [
                ["auto", "What you use"],
                ["search", "Search"],
                ["sent", "Sent"],
                ["drafts", "Drafts"],
                ["calendar", "Calendar"],
                ["followups", "Follow-ups"],
                ["promises", "Promises"],
                ["people", "People"],
                ["team", "Shared mailboxes"],
              ] as const
            ).filter(([id]) => !(id in features) || features[id as "calendar"].on)}
          />
        </Setting>
        <KeepMail />
      </MoreChoices>
    </>
  );
}

/** Getting the app onto the home screen, in the way this browser does it. */
function Install() {
  const install = useInstall();
  const installed = isInstalled();
  return (
    <Setting
      title={installed ? "Installed on this device" : "Put it on your home screen"}
      text={
        installed
          ? "It opens like any other app, without the browser around it."
          : install
            ? "It then opens like any other app, without the browser around it."
            : isApple()
              ? "In Safari or Chrome, press Share, then Add to Home Screen. Open it from there and come back to this page for notifications."
              : "In Chrome on your phone, open the menu with the three dots, then Add to Home screen, then Install."
      }
    >
      {!installed && install && (
        <button type="button" className="btn btn-go" onClick={install}>
          Install
        </button>
      )}
    </Setting>
  );
}

function Devices({ on }: { on: boolean }) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const { turn } = useFeature("phone");
  const [here, setHere] = useState(thisDevice);
  const { data } = useQuery(trpc.phone.devices.queryOptions());
  const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.phone.devices.queryKey() });
  const add = useMutation({
    mutationFn: async () => {
      if (!data) throw new Error("Try again in a moment.");
      const device = await agreeToPush(data.publicKey);
      return client.phone.addDevice.mutate(device);
    },
    onSuccess: ({ id }) => {
      rememberDevice(id);
      setHere(id);
      if (!on) turn(true);
      refresh();
      client.phone.test.mutate({ id }).catch(() => {});
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (id === here) {
        await stopPush();
        setHere(null);
      }
      await client.phone.removeDevice.mutate({ id });
    },
    onSettled: refresh,
  });
  const test = useMutation({
    mutationFn: (id: string) => client.phone.test.mutate({ id }),
    onSuccess: () => toast("Sent. It shows up in a moment."),
    onError: (error) => toast(error.message),
  });
  const devices = data?.devices ?? [];
  const connected = devices.some((d) => d.id === here);
  const blocked = canNotify() && Notification.permission === "denied";
  return (
    <Setting
      title="Notifications on this device"
      text={
        !canNotify()
          ? isApple() && !isInstalled()
            ? "An iPhone allows them only for an app on the home screen. Put it there first, then open it from there."
            : "This browser can't show notifications."
          : blocked
            ? "They are blocked for this site. Allow them in the settings of your browser, then come back."
            : connected
              ? "On. Choose below what is worth one."
              : "Your browser asks once if that is all right."
      }
      below
    >
      {canNotify() && !blocked && !connected && (
        <button
          type="button"
          className="btn btn-go"
          disabled={add.isPending || !data}
          onClick={() => add.mutate()}
        >
          {add.isPending ? "Connecting" : "Turn on notifications here"}
        </button>
      )}
      {add.isError && (
        <p role="alert" className="mt-2 font-medium text-ember">
          {add.error instanceof NotAllowed
            ? "You said no to the browser. Allow notifications for this site there to turn them on."
            : "That did not work. Check your connection and try again."}
        </p>
      )}
      {devices.length > 0 && (
        <ul className="mt-3 border-t">
          {devices.map((device) => {
            const DeviceIcon = /Mac|Windows/.test(device.name) ? Laptop : DeviceMobile;
            return (
              <li key={device.id} className="flex items-center gap-3 border-b py-2.5">
                <DeviceIcon size={20} className="shrink-0 text-soft" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">
                    {device.name}
                    {device.id === here && (
                      <span className="font-normal text-soft"> (this one)</span>
                    )}
                  </span>
                  <span className="block text-sm text-soft">
                    {device.reachedAt
                      ? `Last notification ${recently(device.reachedAt)}`
                      : "Nothing sent yet"}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-text"
                  disabled={test.isPending}
                  onClick={() => test.mutate(device.id)}
                >
                  Try it
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={`Stop notifications on ${device.name}`}
                  title="Stop notifications there"
                  onClick={() => remove.mutate(device.id)}
                >
                  <Trash size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Setting>
  );
}

/** Mail for when there is no connection. Decided on each device, because it stays on that device. */
function KeepMail() {
  const [keeps, setKeeps] = useState(keepsMail);
  return (
    <SwitchSetting
      title="Read without a connection"
      text="Keeps the mail you looked at on this device for a week, so it opens at once and also without a connection. Anyone who can unlock this device could read it. Signing out deletes it."
      on={keeps}
      onChange={(on) => {
        setKeeps(on);
        setKeepsMail(on);
        if (!on) forgetMail();
      }}
    />
  );
}

function Always({ value, onSave }: { value: string[]; onSave: (list: string[]) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const address = text.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return toast("That is not an email address.");
    if (!value.includes(address)) onSave([...value, address]);
    setText("");
  };
  return (
    <Setting title="People who always get through" text="Also in quiet hours." below>
      <form
        className="flex max-w-[26rem] gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <input
          type="email"
          inputMode="email"
          className="input"
          aria-label="Address that always gets through"
          placeholder="name@example.com"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="btn btn-line h-10!" disabled={!text.trim()}>
          Add
        </button>
      </form>
      {value.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {value.map((address) => (
            <li key={address}>
              <button
                type="button"
                className="btn btn-line font-medium"
                title="Remove"
                onClick={() => onSave(value.filter((a) => a !== address))}
              >
                {address}
                <Trash size={14} aria-label="Remove" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Setting>
  );
}

/** Several choices below each other, for when they need more than two words. */
function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="-mx-3 grid">
      {options.map(([id, name]) => (
        <label
          key={id}
          className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-lg hover:bg-hover has-checked:field has-focus-visible:outline-2 has-focus-visible:outline-ink"
        >
          <input
            type="radio"
            name={label}
            className="size-4 shrink-0 accent-go outline-none"
            checked={value === id}
            onChange={() => onChange(id)}
          />
          {name}
        </label>
      ))}
    </div>
  );
}

function Pick<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <select
      aria-label={label}
      className="input w-auto min-w-44 bg-page"
      value={value}
      onChange={(event) => {
        const chosen = options.find(([id]) => String(id) === event.target.value);
        if (chosen) onChange(chosen[0]);
      }}
    >
      {options.map(([id, name]) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  );
}

const hours = Array.from(
  { length: 24 },
  (_, h) => [h, `${h % 12 || 12}${h < 12 ? "am" : "pm"}`] as const,
);
const Hour = (props: { label: string; value: number; onChange: (hour: number) => void }) => (
  <Pick {...props} options={hours} />
);
