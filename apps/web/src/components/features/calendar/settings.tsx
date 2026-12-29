import { ArrowsClockwise, Trash } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { toast } from "sonner";
import { recently } from "@/lib/format";
import { type Features, type MailboxColor, useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { usePreferences } from "@/lib/use-preferences";
import {
  Editable,
  MoreChoices,
  Options,
  Setting,
  Stepper,
  Switch,
  SwitchSetting,
} from "../../mail/controls";
import { Pick } from "./bits";
import { AddCalendar, ConnectGoogle } from "./connect";
import { useCalendars, useRefreshCalendar, useSources } from "./hooks";
import { halfHours, minuteOfDay, minutesWords, type Sources, zoneWords } from "./lib";

type Settings = Features["calendar"]["settings"];
type Change = (patch: Partial<Settings>) => void;
const Part = ({ children }: { children: string }) => (
  <h2 className="flare mt-12 mb-4 text-2xl">{children}</h2>
);
const minuteOptions = (list: number[], zero: string) =>
  list.map((m) => [m, m ? minutesWords(m) : zero] as const);

/** Everything about the calendar. What people need first comes first. */
export function CalendarSettings() {
  const { feature, set } = useFeature("calendar");
  if (!feature) return null;
  const { settings } = feature;
  return (
    <>
      <Calendars on={feature.on} />
      <Free settings={settings} set={set} />
      <Told settings={settings} set={set} />
      <MoreChoices>
        <View settings={settings} set={set} />
        <NewEvents settings={settings} set={set} />
        <Offers settings={settings} set={set} />
        <Invites settings={settings} set={set} />
        <Checking settings={settings} set={set} />
      </MoreChoices>
    </>
  );
}

function Calendars({ on }: { on: boolean }) {
  const trpc = useTRPC();
  const { data } = useSources();
  const refresh = useRefreshCalendar();
  const now = useMutation(trpc.calendar.refresh.mutationOptions({ onSuccess: refresh }));
  return (
    <section aria-label="Your calendars">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flare text-2xl">Your calendars</h2>
        {on && data?.sources.some((s) => s.kind !== "here") && (
          <button
            type="button"
            className="btn btn-text px-2.5"
            disabled={now.isPending}
            onClick={() =>
              now.mutate(undefined, { onSuccess: () => toast("Looking for changes now") })
            }
          >
            <ArrowsClockwise size={15} aria-hidden="true" /> Look for changes
          </button>
        )}
      </div>
      {data?.sources.map((source) => (
        <Source key={source.id} source={source} on={on} />
      ))}
      <div className={data?.sources.length ? "mt-6" : ""}>
        <AddCalendar />
      </div>
    </section>
  );
}

const colors: MailboxColor[] = ["plum", "sea", "sun", "rose", "sky", "leaf", "clay", "stone"];

function Source({ source, on }: { source: Sources["sources"][number]; on: boolean }) {
  const trpc = useTRPC();
  const refresh = useRefreshCalendar();
  const [asking, setAsking] = useState(false);
  const onError = (error: { message: string }) => toast(error.message);
  const remove = useMutation(
    trpc.calendar.removeSource.mutationOptions({ onSuccess: refresh, onError }),
  );
  const update = useMutation(
    trpc.calendar.updateCalendar.mutationOptions({ onSuccess: refresh, onError }),
  );
  const change = (patch: Parameters<typeof update.mutate>[0]) => update.mutate(patch);
  return (
    <section className="mb-6 border-t pt-4" aria-label={source.name}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-lg font-semibold">{source.name}</h3>
          <p
            className={clsx("text-pretty", source.problem ? "font-medium text-ember" : "text-soft")}
          >
            {source.problem ??
              (source.kind === "here"
                ? "Kept in this app. Guests get their invitations by email."
                : !source.syncedAt
                  ? on
                    ? "Bringing in the events"
                    : "Comes in when you turn the calendar on"
                  : `${source.kind === "feed" ? "Only read here" : "Google Calendar"}, checked ${recently(source.syncedAt)}`)}
          </p>
        </div>
        <button
          type="button"
          className="btn-icon"
          aria-label={`Remove ${source.name}`}
          title="Remove"
          onClick={() => setAsking(!asking)}
        >
          <Trash size={16} />
        </button>
      </div>
      {source.state === "reconnect" && (
        <div className="mt-3">
          <ConnectGoogle address={source.name} className="btn btn-go">
            Connect again
          </ConnectGoogle>
        </div>
      )}
      {asking && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-hover px-4 py-3">
          <p className="mr-auto text-pretty">
            {source.kind === "here"
              ? "This deletes the calendar with everything in it. It is kept nowhere else."
              : "It goes away here. Nothing changes where it comes from."}
          </p>
          <button
            type="button"
            className="btn btn-go"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ id: source.id })}
          >
            {source.kind === "here" ? "Delete it" : "Remove it"}
          </button>
          <button type="button" className="btn btn-text" onClick={() => setAsking(false)}>
            Keep it
          </button>
        </div>
      )}
      {source.calendars.length > 0 && (
        <ul className="mt-2">
          <li className="flex items-center gap-3 pt-1 pb-0.5 text-sm text-soft" aria-hidden="true">
            <span className="flex-1" />
            <span className="w-14 text-center">Show</span>
            <span className="w-14 text-center">Busy</span>
          </li>
          {source.calendars.map((calendar) => (
            <li key={calendar.id} className="flex min-h-11 items-center gap-3">
              <span className="relative grid size-8 shrink-0 place-items-center rounded-md hover:bg-hover">
                <span data-color={calendar.color} className="tag-dot" aria-hidden="true" />
                <select
                  aria-label={`Colour of ${calendar.name}`}
                  title="Colour"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  value={calendar.color}
                  onChange={(event) =>
                    change({ id: calendar.id, color: event.target.value as MailboxColor })
                  }
                >
                  {colors.map((color) => (
                    <option key={color} value={color}>
                      {color}
                    </option>
                  ))}
                </select>
              </span>
              <span className="min-w-0 flex-1 truncate">
                {calendar.name}
                {!calendar.canWrite && source.kind === "google" && (
                  <span className="text-sm text-soft"> read only</span>
                )}
              </span>
              <span className="grid w-14 justify-items-center">
                <Switch
                  label={`Show ${calendar.name}`}
                  on={calendar.shown}
                  onChange={(shown) => change({ id: calendar.id, shown })}
                />
              </span>
              <span className="grid w-14 justify-items-center">
                <Switch
                  label={`${calendar.name} makes me busy`}
                  on={calendar.busy}
                  onChange={(busy) => change({ id: calendar.id, busy })}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function View({ settings, set }: { settings: Settings; set: Change }) {
  return (
    <>
      <Part>How it looks</Part>
      <Setting title="Opens with" text="A phone shows the day instead of the week.">
        <Options
          label="Opens with"
          options={
            [
              ["day", "Day"],
              ["week", "Week"],
              ["list", "List"],
            ] as const
          }
          value={settings.view}
          onChange={(view) => set({ view })}
        />
      </Setting>
      <Setting title="The week starts on">
        <Options
          label="The week starts on"
          options={
            [
              [1, "Monday"],
              [0, "Sunday"],
              [6, "Saturday"],
            ] as const
          }
          value={settings.weekStart}
          onChange={(weekStart) => set({ weekStart })}
        />
      </Setting>
      <Setting title="Clock" text="On the calendar, and in times you send to others.">
        <Options
          label="Clock"
          options={
            [
              ["12", "3pm"],
              ["24", "15:00"],
            ] as const
          }
          value={settings.clock}
          onChange={(clock) => set({ clock })}
        />
      </Setting>
      <SwitchSetting
        title="Show what you declined"
        text="Crossed out, so you still see that it takes place."
        on={settings.showDeclined}
        onChange={(showDeclined) => set({ showDeclined })}
      />
    </>
  );
}

function NewEvents({ settings, set }: { settings: Settings; set: Change }) {
  const { writable, all } = useCalendars();
  const main = writable.find((c) => c.main) ?? writable[0];
  return (
    <>
      <Part>New events</Part>
      {writable.length > 0 && (
        <Setting title="Goes into" text="You can choose another one for each event.">
          <Pick
            label="New events go into"
            value={writable.some((c) => c.id === settings.newIn) ? settings.newIn : ""}
            options={[
              ["", `Main calendar${main ? `, ${main.name}` : ""}`] as const,
              ...writable.map((c) => [c.id, c.name] as const),
            ]}
            onChange={(newIn) => set({ newIn })}
          />
        </Setting>
      )}
      <Setting title="Usual length" text="For new events, and for the times you offer.">
        <Pick
          label="Usual length"
          value={settings.length}
          options={minuteOptions([10, 15, 20, 25, 30, 45, 50, 60, 90, 120], "")}
          onChange={(length) => set({ length })}
        />
      </Setting>
      {all.some((c) => c.kind === "google") && (
        <SwitchSetting
          title="Add a Google Meet link"
          text="To new events with guests, in calendars at Google. You can leave it out each time."
          on={settings.videoLink}
          onChange={(videoLink) => set({ videoLink })}
        />
      )}
    </>
  );
}

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function Free({ settings, set }: { settings: Settings; set: Change }) {
  const { hours, weekStart, clock } = settings;
  const order = Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);
  const edit = (day: number, patch: Partial<Settings["hours"][number]>) =>
    set({ hours: hours.map((h, i) => (i === day ? { ...h, ...patch } : h)) });
  const times = halfHours.map((m) => [m, minuteOfDay(m, clock)] as const);
  return (
    <>
      <Part>When you have time for others</Part>
      <Setting
        title="Hours for meetings"
        text="Times outside of these are never offered. You can still plan anything there yourself."
        below
      >
        <ul className="grid gap-1">
          {order.map((day) => {
            const open = hours[day];
            if (!open) return null;
            return (
              <li key={day} className="flex min-h-12 items-center gap-x-3">
                <Switch
                  label={weekdays[day] ?? ""}
                  on={open.on}
                  onChange={(on) => edit(day, { on })}
                />
                <span className="w-24 max-wide:w-9">
                  {weekdays[day]?.slice(0, 3)}
                  <span className="max-wide:hidden">{weekdays[day]?.slice(3)}</span>
                </span>
                {open.on ? (
                  <span className="flex items-center gap-2">
                    <Pick
                      label={`${weekdays[day]} from`}
                      className="py-1! max-wide:w-[min(6.5rem,50vw-5.375rem)]! max-wide:pr-[min(0.375rem,25vw-5.5rem)]! max-wide:pl-[min(0.5rem,25vw-4.75rem)]! max-[22rem]:appearance-none"
                      value={open.from}
                      options={times.filter(([m]) => m < 1440)}
                      onChange={(from) => edit(day, { from, to: Math.max(open.to, from + 30) })}
                    />
                    to
                    <Pick
                      label={`${weekdays[day]} to`}
                      className="py-1! max-wide:w-[min(6.5rem,50vw-5.375rem)]! max-wide:pr-[min(0.375rem,25vw-5.5rem)]! max-wide:pl-[min(0.5rem,25vw-4.75rem)]! max-[22rem]:appearance-none"
                      value={open.to}
                      options={times.filter(([m]) => m > open.from)}
                      onChange={(to) => edit(day, { to })}
                    />
                  </span>
                ) : (
                  <span className="text-soft">No meetings</span>
                )}
              </li>
            );
          })}
        </ul>
      </Setting>
      <Setting
        title="Time kept free around a meeting"
        text="So you can prepare, travel or breathe."
      >
        <span className="flex flex-wrap items-center gap-2">
          <Pick
            label="Free before a meeting"
            value={settings.before}
            options={minuteOptions([0, 5, 10, 15, 30, 45, 60], "Nothing")}
            onChange={(before) => set({ before })}
          />
          before
          <Pick
            label="Free after a meeting"
            value={settings.after}
            options={minuteOptions([0, 5, 10, 15, 30, 45, 60], "Nothing")}
            onChange={(after) => set({ after })}
          />
          after
        </span>
      </Setting>
      <Setting title="Shortest notice" text="The first time offered is at least this far away.">
        <Pick
          label="Shortest notice"
          value={settings.notice}
          options={[
            [0, "None"],
            [1, "1 hour"],
            [2, "2 hours"],
            [4, "4 hours"],
            [8, "8 hours"],
            [24, "1 day"],
            [48, "2 days"],
            [72, "3 days"],
            [168, "1 week"],
          ]}
          onChange={(notice) => set({ notice })}
        />
      </Setting>
      <Setting title="How far ahead" text="Later days are not offered.">
        <Pick
          label="How far ahead"
          value={settings.ahead}
          options={[
            [3, "3 days"],
            [5, "5 days"],
            [7, "1 week"],
            [14, "2 weeks"],
            [21, "3 weeks"],
            [30, "1 month"],
            [60, "2 months"],
          ]}
          onChange={(ahead) => set({ ahead })}
        />
      </Setting>
      <Setting title="Meetings start" text="Which minutes of the hour are offered.">
        <Options
          label="Meetings start"
          options={
            [
              [60, "On the hour"],
              [30, "Every half hour"],
              [15, "Every quarter"],
            ] as const
          }
          value={settings.step}
          onChange={(step) => set({ step })}
        />
      </Setting>
      <Setting
        title="Most meetings a day"
        text={
          settings.perDay
            ? "A day with this many has no free time left."
            : "No limit. Turn it up to keep days from filling."
        }
      >
        {settings.perDay ? (
          <span className="flex items-center gap-3">
            <Stepper
              label="Most meetings a day"
              value={settings.perDay}
              min={1}
              max={20}
              unit={["meeting", "meetings"]}
              onChange={(perDay) => set({ perDay })}
            />
            <button type="button" className="link" onClick={() => set({ perDay: 0 })}>
              No limit
            </button>
          </span>
        ) : (
          <button type="button" className="btn btn-line" onClick={() => set({ perDay: 5 })}>
            Set a limit
          </button>
        )}
      </Setting>
      <SwitchSetting
        title="A maybe keeps the time taken"
        text="Also invitations you have not answered. Off means others can still be offered that time."
        on={settings.tentativeBusy}
        onChange={(tentativeBusy) => set({ tentativeBusy })}
      />
    </>
  );
}

function Offers({ settings, set }: { settings: Settings; set: Change }) {
  const { timeZone } = usePreferences();
  const save = async (patch: Partial<Settings>) => set(patch);
  return (
    <>
      <Part>Offering times</Part>
      <Setting title="How many times" text="Suggested when you offer times. You can choose others.">
        <span className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Stepper
            label="How many times"
            value={settings.offer}
            min={1}
            max={8}
            unit={["time", "times"]}
            onChange={(offer) => set({ offer })}
          />
          <Stepper
            label="Most on one day"
            value={settings.offerPerDay}
            min={1}
            max={4}
            unit={["a day", "a day"]}
            onChange={(offerPerDay) => set({ offerPerDay })}
          />
        </span>
      </Setting>
      <Setting title="Before the times" text="Leave it empty to write that yourself." below>
        <Editable
          label="Before the times"
          value={settings.offerIntro}
          emptyLabel="Leave it out"
          maxLength={300}
          onSave={(offerIntro) => save({ offerIntro })}
        />
      </Setting>
      <Setting title="After the times" below>
        <Editable
          label="After the times"
          value={settings.offerOutro}
          placeholder="For example: If none of these fit, tell me what does."
          emptyLabel="Leave it out"
          maxLength={300}
          onSave={(offerOutro) => save({ offerOutro })}
        />
      </Setting>
      <Setting title="Written as">
        <Options
          label="Written as"
          options={
            [
              ["list", "A list"],
              ["sentence", "One sentence"],
            ] as const
          }
          value={settings.offerForm}
          onChange={(offerForm) => set({ offerForm })}
        />
      </Setting>
      <SwitchSetting
        title="Say which clock it is"
        text={
          timeZone
            ? `Adds "Times are in ${zoneWords(timeZone)}".`
            : "Adds the place whose time it is."
        }
        on={settings.sayZone}
        onChange={(sayZone) => set({ sayZone })}
      />
      <Setting
        title="Also in another place's time"
        text="For people who are somewhere else. Every time is then written twice."
      >
        <ZonePick value={settings.alsoZone} onChange={(alsoZone) => set({ alsoZone })} />
      </Setting>
      <SwitchSetting
        title="Ready answers use your free times"
        text='When someone asks "when can we meet", autopilot offers times you really have free. They are checked again when you send.'
        on={settings.autopilot}
        onChange={(autopilot) => set({ autopilot })}
      />
      <SwitchSetting
        title="Keep offered times free"
        text="Puts them on your calendar as held once the mail has left. They go away when a time is picked, or after some days."
        on={settings.hold}
        onChange={(hold) => set({ hold })}
      />
      {settings.hold && (
        <Setting title="Hold them for">
          <Stepper
            label="Hold them for"
            value={settings.holdDays}
            min={1}
            max={14}
            unit={["day", "days"]}
            onChange={(holdDays) => set({ holdDays })}
          />
        </Setting>
      )}
    </>
  );
}

function ZonePick({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const zones = Intl.supportedValuesOf("timeZone");
  return (
    <Pick
      label="Also in another place's time"
      value={value}
      options={[
        ["", "No other place"] as const,
        ...zones.map((zone) => [zone, zone.replaceAll("_", " ").replaceAll("/", ", ")] as const),
      ]}
      onChange={onChange}
    />
  );
}

function Invites({ settings, set }: { settings: Settings; set: Change }) {
  return (
    <>
      <Part>Invitations</Part>
      <Setting
        title="When an invitation comes"
        text={
          settings.invites === "ask"
            ? "It waits in the mail until you answer. Google may still show it on its own calendar."
            : "It goes on your calendar at once, marked as not answered. Nobody is told."
        }
      >
        <Options
          label="When an invitation comes"
          options={
            [
              ["ask", "Ask me"],
              ["tentative", "Put it on as a maybe"],
            ] as const
          }
          value={settings.invites}
          onChange={(invites) => set({ invites })}
        />
      </Setting>
      <SwitchSetting
        title="Mark the mail done after you answer"
        text="Mail where a person asks something else as well stays where it is."
        on={settings.doneAfterAnswer}
        onChange={(doneAfterAnswer) => set({ doneAfterAnswer })}
      />
      <SwitchSetting
        title="Hide invitations you answered"
        text="The card on top of the mail becomes one line."
        on={settings.hideAnswered}
        onChange={(hideAnswered) => set({ hideAnswered })}
      />
    </>
  );
}

function Told({ settings, set }: { settings: Settings; set: Change }) {
  return (
    <>
      <Part>Reminders</Part>
      <SwitchSetting
        title="What is next, on top of Today"
        text="One line with your next event, and whether invitations wait."
        on={settings.inToday}
        onChange={(inToday) => set({ inToday })}
      />
      <Setting
        title="Before an event"
        text="On your phone, when its notifications are on. An event can have its own reminder."
      >
        <Pick
          label="Before an event"
          value={settings.remind}
          options={[
            [0, "Never"],
            ...minuteOptions([1, 5, 10, 15, 30, 60, 120, 1440], "").map(
              ([m, text]) => [m, `${text.replace("1 minutes", "1 minute")} before`] as const,
            ),
          ]}
          onChange={(remind) => set({ remind })}
        />
      </Setting>
      <SwitchSetting
        title="When a guest answers"
        text="Tells you who is coming to an event you planned in this app."
        on={settings.tellAnswers}
        onChange={(tellAnswers) => set({ tellAnswers })}
      />
      <SwitchSetting
        title="The day ahead"
        text="Once a day, what is planned and what still waits for an answer."
        on={settings.overview}
        onChange={(overview) => set({ overview })}
      />
      {settings.overview && (
        <Setting title="At">
          <Pick
            label="The day ahead comes at"
            value={settings.overviewHour}
            options={Array.from(
              { length: 24 },
              (_, hour) => [hour, minuteOfDay(hour * 60, settings.clock)] as const,
            )}
            onChange={(overviewHour) => set({ overviewHour })}
          />
        </Setting>
      )}
    </>
  );
}

function Checking({ settings, set }: { settings: Settings; set: Change }) {
  const { all } = useCalendars();
  const google = all.some((c) => c.kind === "google");
  const feed = all.some((c) => c.kind === "feed");
  if (!google && !feed) return null;
  return (
    <>
      <Part>Looking for changes</Part>
      {google && (
        <Setting title="At Google" text="Changes you make here are there at once.">
          <Pick
            label="Look at Google every"
            value={settings.googleEvery}
            options={[1, 2, 5, 10, 15, 30, 60].map(
              (m) => [m, m === 1 ? "Every minute" : `Every ${minutesWords(m)}`] as const,
            )}
            onChange={(googleEvery) => set({ googleEvery })}
          />
        </Setting>
      )}
      {feed && (
        <Setting title="Calendars by address">
          <Pick
            label="Look at addresses every"
            value={settings.feedEvery}
            options={[15, 30, 60, 180, 360, 720, 1440].map(
              (m) =>
                [
                  m,
                  `Every ${minutesWords(m).replace("1 hour", "hour").replace("1 day", "day")}`,
                ] as const,
            )}
            onChange={(feedEvery) => set({ feedEvery })}
          />
        </Setting>
      )}
    </>
  );
}
