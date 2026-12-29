import { useFeature } from "@/lib/use-features";
import { MoreChoices, Setting, Stepper, SwitchSetting } from "../../mail/controls";
import { MailboxesField } from "../fields";

export function PromisesSettings() {
  const { feature, set } = useFeature("promises");
  if (!feature) return null;
  const s = feature.settings;
  return (
    <>
      <SwitchSetting
        title="What I promised"
        text="Found in the mail you send, when you write that you will do something."
        on={s.mine}
        onChange={(mine) => set({ mine })}
      />
      <SwitchSetting
        title="What others promised me"
        text="Found in the mail you get, so you know whom to ask."
        on={s.theirs}
        onChange={(theirs) => set({ theirs })}
      />
      <SwitchSetting
        title="Show them on Today"
        text="At the top, when one is nearly due."
        on={s.onToday}
        onChange={(onToday) => set({ onToday })}
      />
      <Setting
        title="Days before the date"
        text="When it comes up on Today and on your phone. 0 is the day itself."
      >
        <Stepper
          label="Days before the date"
          value={s.before}
          min={0}
          max={7}
          unit={["day", "days"]}
          onChange={(before) => set({ before })}
        />
      </Setting>
      <MoreChoices>
        <SwitchSetting
          title="Remind me on my phone"
          text="Once for each, about what you promised yourself. Needs notifications to be on."
          on={s.tell}
          onChange={(tell) => set({ tell })}
        />
        <SwitchSetting
          title="Take them off by themselves"
          text="When a later email shows that it was done. You can put one back."
          on={s.close}
          onChange={(close) => set({ close })}
        />
        <Setting title="In which mailboxes" below>
          <MailboxesField
            label="In which mailboxes"
            value={s.mailboxIds}
            onChange={(mailboxIds) => set({ mailboxIds })}
          />
        </Setting>
      </MoreChoices>
    </>
  );
}
