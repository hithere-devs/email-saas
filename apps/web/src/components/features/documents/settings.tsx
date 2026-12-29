import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { plural } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { MoreChoices, Options, Setting, Stepper, SwitchSetting } from "../../mail/controls";
import { Checks, Group, MailboxChoice } from "../choices";
import { kinds } from "./kinds";

/** Everything that can be chosen about it. Shown under its switch, also while it is off. */
export function DocumentsSettings() {
  const { feature, set } = useFeature("documents");
  if (!feature) return null;
  const s = feature.settings;
  const byItself = s.when === "arrival";
  return (
    <>
      <Group title="When files are read">
        <Setting
          title="When"
          text={
            byItself
              ? "Files are read soon after the mail arrives, so search and AI know them right away."
              : "Only when you press Look inside, or ask the agent about a file."
          }
        >
          <Options
            label="When files are read"
            options={
              [
                ["asked", "When I ask"],
                ["arrival", "As mail arrives"],
              ] as const
            }
            value={s.when}
            onChange={(when) => set({ when })}
          />
        </Setting>
        {byItself && (
          <>
            <MailboxChoice
              title="In these mailboxes"
              text="In the others, files are read only when you ask."
              value={s.mailboxIds}
              onChange={(mailboxIds) => set({ mailboxIds })}
            />
            <SwitchSetting
              title="Files from programs"
              text="Invoices, tickets and statements that a system sends. Newsletters are part of this too."
              on={s.automatic}
              onChange={(automatic) => set({ automatic })}
            />
            <SwitchSetting
              title="Files that I send"
              text="So you find them again by what is in them."
              on={s.sent}
              onChange={(sent) => set({ sent })}
            />
            <Setting title="Files in older mail" text="How far back it goes when you turn this on.">
              <Options
                label="Files in older mail"
                options={
                  [
                    [1, "A day"],
                    [7, "A week"],
                    [30, "A month"],
                    [90, "3 months"],
                    [365, "A year"],
                  ] as const
                }
                value={s.backDays}
                onChange={(backDays) => set({ backDays })}
              />
            </Setting>
            <Setting
              title="At most each day"
              text="What is over it waits for the next day. Files you open yourself don't count."
            >
              <Options
                label="At most each day"
                options={
                  [
                    [25, "25"],
                    [100, "100"],
                    [300, "300"],
                    [1000, "1,000"],
                  ] as const
                }
                value={s.perDay}
                onChange={(perDay) => set({ perDay })}
              />
            </Setting>
          </>
        )}
      </Group>

      <Group title="What it is used for">
        <SwitchSetting
          title="Search"
          text="Search also looks inside files, and says which page or sheet it found."
          on={s.inSearch}
          onChange={(inSearch) => set({ inSearch })}
        />
        <SwitchSetting
          title="Summaries and answers"
          text="When AI sums up a conversation or writes an answer, it also gets the start of its files."
          on={s.inAnswers}
          onChange={(inAnswers) => set({ inAnswers })}
        />
        {s.inAnswers && (
          <Setting
            title="How much of a file AI gets"
            text="More helps with contracts and reports. It also takes the model longer."
          >
            <Options
              label="How much of a file AI gets"
              options={
                [
                  ["short", "About half a page"],
                  ["long", "About two pages"],
                ] as const
              }
              value={s.extract}
              onChange={(extract) => set({ extract })}
            />
          </Setting>
        )}
        <SwitchSetting
          title="The agent"
          text="It can read whole files, turn a sheet into a list, and make Excel and CSV files for you."
          on={s.forAgent}
          onChange={(forAgent) => set({ forAgent })}
        />
      </Group>

      <MoreChoices>
        <Group
          title="Which files"
          text="Pictures and scans have no text to read, so they are left out."
        >
          <Setting title="Kinds" below>
            <Checks
              label="Kinds"
              options={kinds.map(({ id, name, text }) => ({ id, name, text }))}
              value={kinds.flatMap(({ id }) => (s[id] ? [id] : []))}
              onChange={(chosen) =>
                set(Object.fromEntries(kinds.map(({ id }) => [id, chosen.includes(id)])))
              }
            />
          </Setting>
          <Setting title="Largest file" text="Larger ones can still be downloaded.">
            <Stepper
              label="Largest file"
              value={s.maxMb}
              min={1}
              max={20}
              unit={["MB", "MB"]}
              onChange={(maxMb) => set({ maxMb })}
            />
          </Setting>
          <Setting title="Most pages" text="Of a longer file, the first pages are read.">
            <Options
              label="Most pages"
              options={
                [
                  [50, "50"],
                  [200, "200"],
                  [500, "500"],
                  [1000, "1,000"],
                ] as const
              }
              value={s.maxPages}
              onChange={(maxPages) => set({ maxPages })}
            />
          </Setting>
          <Setting title="Most rows" text="For each sheet of a spreadsheet.">
            <Options
              label="Most rows"
              options={
                [
                  [1000, "1,000"],
                  [10_000, "10,000"],
                  [50_000, "50,000"],
                ] as const
              }
              value={s.maxRows}
              onChange={(maxRows) => set({ maxRows })}
            />
          </Setting>
        </Group>

        <Group title="What is kept">
          <Setting
            title="Keep the words of a file"
            text="After that they are removed here. The file stays in your mail, and you can read it again."
          >
            <Options
              label="Keep the words of a file"
              options={
                [
                  [0, "As long as the mail"],
                  [365, "A year"],
                  [90, "3 months"],
                  [30, "A month"],
                ] as const
              }
              value={s.keepDays}
              onChange={(keepDays) => set({ keepDays })}
            />
          </Setting>
          <Kept />
        </Group>
      </MoreChoices>
    </>
  );
}

function Kept() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data } = useQuery(trpc.documents.stats.queryOptions());
  const [sure, setSure] = useState(false);
  const forget = useMutation(
    trpc.documents.forgetAll.mutationOptions({
      onSuccess: ({ forgotten }) => {
        setSure(false);
        toast(`Forgot what was in ${plural(forgotten, "file")}`);
        queryClient.invalidateQueries({ queryKey: trpc.documents.pathKey() });
      },
      onError: () => toast("That did not work. Try again."),
    }),
  );
  if (!data) return null;
  return (
    <Setting
      title="Read so far"
      text={`${plural(data.files, "file")}${data.today ? `, ${data.today} of them by itself in the last day` : ""}.${data.failed ? ` ${plural(data.failed, "file")} could not be read.` : ""}`}
    >
      {data.files > 0 &&
        (sure ? (
          <span className="flex flex-wrap gap-1">
            <button
              type="button"
              className="btn btn-go"
              disabled={forget.isPending}
              onClick={() => forget.mutate()}
            >
              Forget all of it
            </button>
            <button type="button" className="btn btn-text" onClick={() => setSure(false)}>
              Keep it
            </button>
          </span>
        ) : (
          <button type="button" className="btn btn-line" onClick={() => setSure(true)}>
            Forget it
          </button>
        ))}
    </Setting>
  );
}
