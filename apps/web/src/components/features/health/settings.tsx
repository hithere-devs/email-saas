import { useQuery } from "@tanstack/react-query";
import { go } from "@/lib/routes";
import { type Features, useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { usePreferences } from "@/lib/use-preferences";
import { Editable, MoreChoices, Options, Setting, SwitchSetting } from "../../mail/controls";
import { useDesk } from "../../mail/desk";
import { Tag } from "../../mail/mailbox";
import { Group, NumberField } from "../fields";

type Settings = Features["health"]["settings"];
type Numbers = Pick<Settings, "startPerDay" | "growPerDay" | "topPerDay">;

function Ramp({
  whose,
  value,
  onChange,
}: {
  whose: string;
  value: Numbers;
  onChange: (value: Numbers) => void;
}) {
  const set = (patch: Partial<Numbers>) => {
    const next = { ...value, ...patch };
    onChange({ ...next, topPerDay: Math.max(next.topPerDay, next.startPerDay) });
  };
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-lg">
      Start with
      <NumberField
        label={`${whose}: emails on the first day`}
        value={value.startPerDay}
        min={1}
        max={2000}
        onChange={(startPerDay) => set({ startPerDay })}
      />
      then
      <NumberField
        label={`${whose}: how many more each day`}
        value={value.growPerDay}
        min={0}
        max={2000}
        onChange={(growPerDay) => set({ growPerDay })}
      />
      more each day, up to
      <NumberField
        label={`${whose}: most emails a day`}
        value={value.topPerDay}
        min={1}
        max={2000}
        onChange={(topPerDay) => set({ topPerDay })}
      />
    </div>
  );
}

/** Everything that can be chosen about it. Shown under its switch, also while it is off. */
export function HealthSettings() {
  const trpc = useTRPC();
  const { feature, set } = useFeature("health");
  const { boxes } = useDesk();
  const { sendPerDay } = usePreferences();
  const { data: reachable } = useQuery(trpc.health.reachable.queryOptions());
  if (!feature) return null;
  const s = feature.settings;
  const own = (id: string, numbers: Numbers | null) => {
    const { [id]: _, ...others } = s.perMailbox;
    set({ perMailbox: numbers ? { ...others, [id]: numbers } : others });
  };
  return (
    <>
      <Group
        title="Building up"
        text="Mail services trust a sender they get to know slowly. This is for what the agent sends to new people and for follow-ups. What does not fit moves to the next free moment and is never thrown away."
      >
        <SwitchSetting
          title="Start small and grow"
          text="Grows on days when something was sent. After 30 quiet days it starts over."
          on={s.buildUp}
          onChange={(buildUp) => set({ buildUp })}
        />
        {s.buildUp && (
          <Setting
            title={boxes.length > 1 ? "For each mailbox" : "How fast"}
            text={`The pace under Agent and AI also counts, now ${sendPerDay} a day for all your mailboxes together.`}
            below
          >
            <Ramp whose="Each mailbox" value={s} onChange={(numbers) => set(numbers)} />
            {boxes.length > 1 && (
              <ul className="mt-5 grid gap-4">
                {boxes.map((box) => {
                  const numbers = s.perMailbox[box.id];
                  return (
                    <li key={box.id}>
                      <div className="flex flex-wrap items-center gap-3">
                        <Tag box={box} className="text-sm!" />
                        <button
                          type="button"
                          className="link pointer-coarse:min-h-11"
                          onClick={() =>
                            own(
                              box.id,
                              numbers
                                ? null
                                : {
                                    startPerDay: s.startPerDay,
                                    growPerDay: s.growPerDay,
                                    topPerDay: s.topPerDay,
                                  },
                            )
                          }
                        >
                          {numbers ? "Same as the others" : "Give it its own numbers"}
                        </button>
                      </div>
                      {numbers && (
                        <div className="mt-2">
                          <Ramp
                            whose={box.label}
                            value={numbers}
                            onChange={(next) => own(box.id, next)}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Setting>
        )}
        <Setting
          title="Time between two emails"
          text={
            s.gapSeconds
              ? "At least this long, from the same mailbox."
              : "No break. They leave right after each other."
          }
        >
          <NumberField
            label="Seconds between two emails"
            value={s.gapSeconds}
            min={0}
            max={3600}
            unit="seconds"
            onChange={(gapSeconds) => set({ gapSeconds })}
          />
        </Setting>
        <Setting
          title="Make that time vary"
          text="A person never sends exactly every minute."
          below
        >
          <Options
            label="Make that time vary"
            options={
              [
                [0, "Not at all"],
                [25, "A little"],
                [50, "By half"],
                [80, "A lot"],
              ] as const
            }
            value={s.gapVariation as 50}
            onChange={(gapVariation) => set({ gapVariation })}
          />
        </Setting>
        <Setting
          title="Most to one domain a day"
          text={
            s.perDomain
              ? "Many emails to the same company on one day look like an attack to its mail server."
              : "No limit. Many emails to the same company on one day look like an attack to its mail server."
          }
        >
          <NumberField
            label="Most emails to one domain a day"
            value={s.perDomain}
            min={0}
            max={1000}
            unit={s.perDomain ? "a day" : "means no limit"}
            onChange={(perDomain) => set({ perDomain })}
          />
        </Setting>
        <SwitchSetting
          title="The same limits for mail I send myself"
          text="Off means what you write by hand always leaves at once."
          on={s.limitByHand}
          onChange={(limitByHand) => set({ limitByHand })}
        />
      </Group>

      <Group
        title="Never write to"
        text="Automatic mail never goes to anyone on this list. You can still write to them yourself."
      >
        <SwitchSetting
          title="Add addresses that do not exist"
          text="When a delivery fails for good. A full mailbox does not count."
          on={s.fillFailed}
          onChange={(fillFailed) => set({ fillFailed })}
        />
        <SwitchSetting
          title="Add people who opt out"
          text="Off means you are told, and add them yourself."
          on={s.fillOptOuts}
          onChange={(fillOptOuts) => set({ fillOptOuts })}
        />
        <SwitchSetting
          title="Warn me when I write to them"
          text="A line above the send button."
          on={s.warnByHand}
          onChange={(warnByHand) => set({ warnByHand })}
        />
        <Setting title="The list">
          <button
            type="button"
            className="link pointer-coarse:min-h-11"
            onClick={() => go("health", "never")}
          >
            Open it
          </button>
        </Setting>
      </Group>

      <MoreChoices>
        <Group title="When mail does not arrive">
          <Setting
            title="When too many could not be delivered"
            text="Counted for each mailbox, from three failures on."
            below
          >
            <Options
              label="When too many could not be delivered"
              options={
                [
                  ["pause", "Pause automatic mail"],
                  ["warn", "Only tell me"],
                  ["off", "Do nothing"],
                ] as const
              }
              value={s.onFailures}
              onChange={(onFailures) => set({ onFailures })}
            />
            {s.onFailures !== "off" && (
              <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-lg">
                Too many is
                <NumberField
                  label="Percent that failed"
                  value={s.failPercent}
                  min={1}
                  max={50}
                  onChange={(failPercent) => set({ failPercent })}
                />
                % of the last
                <NumberField
                  label="Out of how many emails"
                  value={s.failWindow}
                  min={10}
                  max={500}
                  unit="emails"
                  onChange={(failWindow) => set({ failWindow })}
                />
              </div>
            )}
          </Setting>
        </Group>

        <Group
          title="A way to opt out"
          text="A line under automatic mail, and the unsubscribe button that Gmail and others show. Many countries require it for mail to many people."
        >
          <SwitchSetting
            title="Add a way to opt out"
            text={
              reachable === false
                ? "This app runs on a private address, where other people can't open the link. It is added once the app has a public address."
                : "Only in mail that goes to one person at a time, because the link is about them."
            }
            on={s.optOut}
            onChange={(optOut) => set({ optOut })}
          />
          {s.optOut && (
            <>
              <Setting title="In which mail" below>
                <Options
                  label="In which mail"
                  options={
                    [
                      ["many", "What goes to three people or more"],
                      ["automatic", "All automatic mail"],
                    ] as const
                  }
                  value={s.optOutFor}
                  onChange={(optOutFor) => set({ optOutFor })}
                />
              </Setting>
              <Setting title="The words" below>
                <Editable
                  label="The words before the link"
                  maxLength={300}
                  value={s.optOutText}
                  placeholder="If you would rather not hear from me,"
                  onSave={async (optOutText) => set({ optOutText })}
                />
              </Setting>
              <Setting title="The words of the link" below>
                <Editable
                  label="The words of the link"
                  oneLine
                  maxLength={80}
                  value={s.optOutLink}
                  onSave={async (optOutLink) => set({ optOutLink })}
                />
                <p className="mt-3 text-sm text-soft">
                  {s.optOutText} <span className="underline">{s.optOutLink}</span>.
                </p>
              </Setting>
            </>
          )}
        </Group>

        <Group title="Before you send">
          <SwitchSetting
            title="Look for what makes mail seem like spam"
            text="Many links, shouting, a link that says one address and leads to another, or only a picture. It is advice above the send button and never stops you."
            on={s.checkDrafts}
            onChange={(checkDrafts) => set({ checkDrafts })}
          />
          {s.checkDrafts && (
            <Setting title="Many links means more than">
              <NumberField
                label="Links before a warning"
                value={s.maxLinks}
                min={1}
                max={50}
                unit="links"
                onChange={(maxLinks) => set({ maxLinks })}
              />
            </Setting>
          )}
        </Group>

        <Group title="Checking your domain" text="Only for addresses with a domain of your own.">
          <Setting title="Look again by itself" below>
            <Options
              label="Look again by itself"
              options={
                [
                  [6, "Every 6 hours"],
                  [24, "Every day"],
                  [72, "Every 3 days"],
                  [168, "Every week"],
                ] as const
              }
              value={s.recheckHours as 24}
              onChange={(recheckHours) => set({ recheckHours })}
            />
          </Setting>
          <SwitchSetting
            title="Tell me when something breaks"
            text="A notification on your phone when a record that was fine is gone or wrong."
            on={s.tellWhenBroken}
            onChange={(tellWhenBroken) => set({ tellWhenBroken })}
          />
          <SwitchSetting
            title="Also ask spam lists"
            text="Asks Spamhaus, SURBL and URIBL about your domain. They don't answer every server. Then it says so."
            on={s.blocklists}
            onChange={(blocklists) => set({ blocklists })}
          />
        </Group>
      </MoreChoices>
    </>
  );
}
