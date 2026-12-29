import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { plural } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { Editable, MoreChoices, Setting, Stepper, SwitchSetting } from "../../mail/controls";
import { MailboxesField } from "../fields";

const day = (text: string) => format(parseISO(text), "EEEE d MMMM");
/** In one sentence, so there is no doubt whether people hear it now. */
export function awayWords(state: string, from: string | null, until: string | null) {
  if (state === "choose") return "Nothing is sent yet. Choose the first day.";
  if (state === "later" && from) return `Starts on ${day(from)}.`;
  if (state === "now")
    return until ? `On until ${day(until)}, then it stops by itself.` : "On until you turn it off.";
  return "Off.";
}

export function AwaySettings() {
  const trpc = useTRPC();
  const { feature, set } = useFeature("away");
  const { data } = useQuery(trpc.away.status.queryOptions());
  if (!feature) return null;
  const s = feature.settings;
  return (
    <>
      {feature.on && data && (
        <p className="mb-5 text-lg font-semibold" aria-live="polite">
          {awayWords(data.state, s.from, s.until)}
          {data.told.length > 0 && (
            <span className="font-normal text-soft">
              {" "}
              {plural(new Set(data.told.map((t) => t.address)).size, "person", "people")} got it in
              the last 30 days.
            </span>
          )}
        </p>
      )}
      <Setting title="What it says" text="Your signature follows by itself." below>
        <Editable
          label="What it says"
          value={s.text}
          maxLength={5000}
          onSave={async (text) => set({ text })}
        />
      </Setting>
      <Setting
        title="From and until"
        text="Both days included. Without a last day it goes on until you turn it off."
        below
      >
        <div className="flex flex-wrap items-center gap-2.5 text-lg">
          <input
            type="date"
            aria-label="First day away"
            className="input w-auto! pointer-coarse:min-h-11"
            value={s.from ?? ""}
            max={s.until ?? undefined}
            onChange={(event) => set({ from: event.target.value || null })}
          />
          to
          <input
            type="date"
            aria-label="Last day away"
            className="input w-auto! pointer-coarse:min-h-11"
            value={s.until ?? ""}
            min={s.from ?? undefined}
            onChange={(event) => set({ until: event.target.value || null })}
          />
          {!s.from && !s.until && (
            <button
              type="button"
              className="btn btn-line"
              onClick={() => set({ from: format(new Date(), "yyyy-MM-dd") })}
            >
              Start today
            </button>
          )}
        </div>
      </Setting>
      <SwitchSetting
        title="Only people I have written to"
        text="Strangers then don't learn that you are away."
        on={s.onlyKnown}
        onChange={(onlyKnown) => set({ onlyKnown })}
      />
      <MoreChoices>
        <Setting
          title="The same person hears it again after"
          text="However often they write in between."
        >
          <Stepper
            label="The same person hears it again after"
            value={s.every}
            min={1}
            max={30}
            unit={["day", "days"]}
            onChange={(every) => set({ every })}
          />
        </Setting>
        <Setting title="For which mailboxes" below>
          <MailboxesField
            label="For which mailboxes"
            value={s.mailboxIds}
            onChange={(mailboxIds) => set({ mailboxIds })}
          />
        </Setting>
      </MoreChoices>
      <p className="mt-6 max-w-[62ch] text-pretty text-soft">
        Newsletters, notices and mailing lists never get an answer. The mail itself stays open for
        you, as if nothing had been sent.
      </p>
    </>
  );
}
