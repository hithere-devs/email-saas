import { ArrowDown, ArrowUp } from "@phosphor-icons/react";
import type { Features } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { MoreChoices, Options, Setting, Stepper, SwitchSetting } from "../../mail/controls";
import { Group } from "../choices";
import { mineParts } from "./mine";

type Part = Features["people"]["settings"]["parts"][number];
const parts: { id: Part; name: string; text: string }[] = [
  { id: "about", name: "In short", text: "Who they are to you and what is open, written by AI" },
  {
    id: "numbers",
    name: "Numbers",
    text: "First and last contact, and how fast each side answers",
  },
  { id: "conversations", name: "Conversations", text: "All of them, from every mailbox" },
  { id: "files", name: "Files", text: "What you sent each other" },
  { id: "keep", name: "Keep in touch", text: "A reminder when it has been quiet" },
  { id: "notes", name: "Notes", text: "What you want to remember" },
  { id: "tags", name: "Tags", text: "To group people, like Clients or Family" },
  { id: "fields", name: "Details", text: "Name, organisation, phone, birthday and your own lines" },
];

/** Everything that can be chosen about it. Shown under its switch, also while it is off. */
export function PeopleSettings() {
  const { feature, set } = useFeature("people");
  if (!feature) return null;
  const s = feature.settings;
  return (
    <>
      <Group title="Who is in the list">
        <Setting title="People" below>
          <Options
            label="Who is in the list"
            options={
              [
                ["written", "Only those I wrote to"],
                ["people", "Everyone, without programs"],
                ["everyone", "Newsletters and programs too"],
              ] as const
            }
            value={s.who}
            onChange={(who) => set({ who })}
          />
        </Setting>
        <Setting title="Order" text="What the list starts with. You can change it on the page.">
          <Options
            label="Order"
            options={
              [
                ["recent", "Last contact"],
                ["most", "Most mail"],
                ["name", "Name"],
                ["waiting", "Waiting longest"],
              ] as const
            }
            value={s.sort}
            onChange={(sort) => set({ sort })}
          />
        </Setting>
        <Setting
          title="One person with several addresses"
          text="Told by the same full name. You can always join and take apart by hand."
        >
          <Options
            label="One person with several addresses"
            options={
              [
                ["suggest", "Ask me"],
                ["auto", "Join them"],
                ["never", "Leave them"],
              ] as const
            }
            value={s.joining}
            onChange={(joining) => set({ joining })}
          />
        </Setting>
      </Group>

      <Group title="Their page">
        <Setting title="Parts" text="What the page shows, in this order." below>
          <Parts value={s.parts} onChange={(next) => set({ parts: next })} />
        </Setting>
        <SwitchSetting
          title="Opens and clicks"
          text="How much of your tracked mail they opened. Only mail to them alone counts."
          on={s.showOpens}
          onChange={(showOpens) => set({ showOpens })}
        />
      </Group>

      <MoreChoices>
        <Group title="In your mail">
          <SwitchSetting
            title="Names open the page"
            text="Press the name of a sender in a conversation or in Sent."
            on={s.links}
            onChange={(links) => set({ links })}
          />
          <SwitchSetting
            title="A card beside the conversation"
            text="Who it is, and when you last had contact. Shown where there is room for both sides."
            on={s.card}
            onChange={(card) => set({ card })}
          />
          {s.card && (
            <SwitchSetting
              title="Your latest note on the card"
              text="Turn it off when others can see your screen."
              on={s.cardNotes}
              onChange={(cardNotes) => set({ cardNotes })}
            />
          )}
        </Group>

        <Group title="Keep in touch">
          <SwitchSetting
            title="Reminders"
            text="You choose for each person whether you want them."
            on={s.keep}
            onChange={(keep) => set({ keep })}
          />
          {s.keep && (
            <>
              <Setting title="Usual time between" text="What a new reminder starts with.">
                <Stepper
                  label="Usual time between"
                  value={s.keepWeeks}
                  min={1}
                  max={52}
                  unit={["week", "weeks"]}
                  onChange={(keepWeeks) => set({ keepWeeks })}
                />
              </Setting>
              <SwitchSetting
                title="Also on my phone"
                text="Once each time, during the day. Needs the notifications of the feature Phone."
                on={s.keepTell}
                onChange={(keepTell) => set({ keepTell })}
              />
            </>
          )}
        </Group>

        <Group title="AI">
          <Setting
            title="In short"
            text="A few sentences about a person, only from your mail with them."
          >
            <Options
              label="In short"
              options={
                [
                  ["never", "Never"],
                  ["asked", "When I ask"],
                  ["auto", "By itself"],
                ] as const
              }
              value={s.about}
              onChange={(about) => set({ about })}
            />
          </Setting>
          {s.about === "auto" && (
            <>
              <Setting title="From how many emails" text="Only for people you also write to.">
                <Stepper
                  label="From how many emails"
                  value={s.aboutFrom}
                  min={2}
                  max={100}
                  unit={["email", "emails"]}
                  onChange={(aboutFrom) => set({ aboutFrom })}
                />
              </Setting>
              <Setting title="Write it again" text="Only when there is new mail since.">
                <Options
                  label="Write it again"
                  options={
                    [
                      [7, "After a week"],
                      [30, "After a month"],
                      [90, "After 3 months"],
                    ] as const
                  }
                  value={s.aboutDays}
                  onChange={(aboutDays) => set({ aboutDays })}
                />
              </Setting>
              <Setting title="At most each day" text="Each one costs a request to the AI model.">
                <Options
                  label="At most each day"
                  options={
                    [
                      [5, "5"],
                      [20, "20"],
                      [100, "100"],
                    ] as const
                  }
                  value={s.aboutPerDay}
                  onChange={(aboutPerDay) => set({ aboutPerDay })}
                />
              </Setting>
            </>
          )}
          <SwitchSetting
            title="AI may use my notes"
            text="When it writes to someone, your notes about them guide the words. They are never quoted. Off keeps your notes out of AI completely."
            on={s.notesForAi}
            onChange={(notesForAi) => set({ notesForAi })}
          />
        </Group>
      </MoreChoices>
    </>
  );
}

function Parts({ value, onChange }: { value: Part[]; onChange: (value: Part[]) => void }) {
  // Hidden ones keep their usual place at the end, so nothing jumps when one is turned off.
  const all = [...value, ...parts.map((p) => p.id).filter((id) => !value.includes(id))];
  const move = (id: Part, by: 1 | -1) => {
    const next = [...value];
    const from = next.indexOf(id);
    next.splice(from, 1);
    next.splice(from + by, 0, id);
    onChange(next);
  };
  return (
    <ul>
      {all.map((id) => {
        const part = parts.find((p) => p.id === id);
        const place = value.indexOf(id);
        const on = place >= 0;
        if (!part) return null;
        return (
          <li key={id} className="flex items-center gap-1 border-b first:border-t">
            <label className="flex min-h-12 min-w-0 flex-1 cursor-pointer items-start gap-3 py-2.5">
              <input
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-go"
                checked={on}
                onChange={() => onChange(on ? value.filter((v) => v !== id) : [...value, id])}
              />
              <span className={on ? "" : "text-soft"}>
                <span className="font-medium">{part.name}</span>
                {mineParts.includes(id) && (
                  <span className="ml-2 text-sm text-soft">your side</span>
                )}
                <span className="block text-soft">{part.text}</span>
              </span>
            </label>
            {on && (
              <>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={`Move ${part.name} up`}
                  disabled={place === 0}
                  onClick={() => move(id, -1)}
                >
                  <ArrowUp size={15} />
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label={`Move ${part.name} down`}
                  disabled={place === value.length - 1}
                  onClick={() => move(id, 1)}
                >
                  <ArrowDown size={15} />
                </button>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
