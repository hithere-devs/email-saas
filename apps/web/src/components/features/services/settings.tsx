import { CaretRight } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { isOther } from "@/lib/mail-service";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { MoreChoices, Options, Setting, SwitchSetting } from "../../mail/controls";
import { useDesk } from "../../mail/desk";
import { Tag } from "../../mail/mailbox";
import { mailboxState } from "../../mail/settings";
import { AddMailboxChoices } from "./add-mailbox";

const Heading = ({ children, text }: { children: string; text?: string }) => (
  <>
    <h2 className="flare mt-14 text-2xl">{children}</h2>
    <p className="mt-1.5 mb-5 max-w-[62ch] text-pretty text-soft">{text}</p>
  </>
);

/** Everything that can be chosen about it. Shown under its switch, also while it is off. */
export function ServicesSettings() {
  const trpc = useTRPC();
  const { boxes } = useDesk();
  const { feature, set } = useFeature("services");
  const { data: choices } = useQuery(trpc.services.choices.queryOptions());
  if (!feature) return null;
  const { settings, on } = feature;
  const mine = boxes.filter(isOther);
  return (
    <>
      {mine.length > 0 && (
        <ul className="border-t">
          {mine.map((box) => {
            const state = mailboxState(box, !on);
            return (
              <li key={box.id} className="border-b">
                <button
                  type="button"
                  className="-mx-3 flex w-[calc(100%+1.5rem)] items-center gap-4 rounded-md px-3 py-3.5 text-left hover:bg-hover"
                  onClick={() => go("settings", box.id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-lg">
                      <Tag box={box} className="text-sm!" />
                      <span className="truncate font-semibold">{box.address}</span>
                      <span className="text-base text-soft">{box.service}</span>
                    </span>
                    <span
                      className={`mt-1 block ${state.bad ? "font-medium text-ember" : "text-soft"}`}
                    >
                      {state.text}
                    </span>
                  </span>
                  <CaretRight size={15} className="shrink-0 text-soft" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {on && (
        <div className={mine.length ? "mt-10" : ""}>
          <AddMailboxChoices />
        </div>
      )}

      <MoreChoices>
        <Heading text="For every mailbox that is not Gmail. Gmail tells this app about changes itself.">
          How mail comes in
        </Heading>
        <SwitchSetting
          title="New mail at once"
          text="Keeps a line open to services that can say when something arrives. Most can. Outlook is asked at the pace below."
          on={settings.live}
          onChange={(live) => set({ live })}
        />
        <Setting
          title="How often to look"
          text="For Outlook, and for services that can't say when something arrives. What you do here always goes out within seconds."
          below
        >
          <Options
            label="How often to look"
            options={
              [
                [15, "15 seconds"],
                [30, "30 seconds"],
                [60, "1 minute"],
                [300, "5 minutes"],
                [900, "15 minutes"],
              ] as const
            }
            value={settings.every}
            onChange={(every) => set({ every })}
          />
        </Setting>
        <Setting
          title="How far back"
          text="Older mail than this stays at the service. After a change, open a mailbox and choose Go through everything again."
          below
        >
          <Options
            label="How far back"
            options={
              [
                [30, "1 month"],
                [90, "3 months"],
                [365, "1 year"],
                [1825, "5 years"],
                [3650, "10 years"],
              ] as const
            }
            value={settings.importDays as 90}
            onChange={(importDays) => set({ importDays })}
          />
        </Setting>
        <Setting
          title="Largest message to bring in with its files"
          text="From larger ones the text comes in. Their files are listed and stay at the service."
          below
        >
          <Options
            label="Largest message to bring in with its files"
            options={
              [
                [10, "10 MB"],
                [25, "25 MB"],
                [50, "50 MB"],
                [100, "100 MB"],
              ] as const
            }
            value={settings.maxMessageMb as 25}
            onChange={(maxMessageMb) => set({ maxMessageMb })}
          />
        </Setting>
        <SwitchSetting
          title="Match loose replies by subject"
          text="Some old mail programs don't say what they answer. A reply with the same subject from the same person then joins that conversation. Never used at Outlook, which keeps track itself."
          on={settings.bySubject}
          onChange={(bySubject) => set({ bySubject })}
        />

        <Heading text="Each mailbox can be changed on its own page later.">
          What a new mailbox starts with
        </Heading>
        <Setting
          title="Folders that come in"
          text="Spam goes to Spam, and drafts never come in."
          below
        >
          <Options
            label="Folders that come in"
            options={
              [
                ["all", "Every folder"],
                ["main", "Only the usual ones"],
              ] as const
            }
            value={settings.folders}
            onChange={(folders) => set({ folders })}
          />
        </Setting>
        <Setting title="When you mark mail done" text="Here it always moves to Done." below>
          <Options
            label="When you mark mail done"
            options={
              [
                [false, "Keep it in the inbox there, read"],
                [true, "Archive it there"],
              ] as const
            }
            value={settings.archiveOnDone}
            onChange={(archiveOnDone) => set({ archiveOnDone })}
          />
        </Setting>
        <Setting title="When you throw mail away" text="Here it always moves to Trash." below>
          <Options
            label="When you throw mail away"
            options={
              [
                [false, "Move it to the trash there"],
                [true, "Leave it where it is there"],
              ] as const
            }
            value={settings.leaveTrash}
            onChange={(leaveTrash) => set({ leaveTrash })}
          />
        </Setting>
        <Setting
          title="A copy of what you send"
          text="In the Sent folder of the service. By itself means it is added where the service does not do that."
          below
        >
          <Options
            label="A copy of what you send"
            options={
              [
                ["auto", "By itself"],
                ["always", "Always add it"],
                ["never", "Never add it"],
              ] as const
            }
            value={settings.sentCopy}
            onChange={(sentCopy) => set({ sentCopy })}
          />
        </Setting>

        <Heading text="Mailboxes that are here already stay when you turn one off.">
          What can be added
        </Heading>
        <SwitchSetting
          title="Outlook and Microsoft 365"
          text={
            choices && !choices.microsoft
              ? "This server has to be known to Microsoft first. Whoever runs it needs about ten minutes for that. The guide is in docs/features/services.md."
              : "You sign in at Microsoft. This app never sees that password."
          }
          on={settings.outlook}
          onChange={(outlook) => set({ outlook })}
        />
        <SwitchSetting
          title="Any service with IMAP"
          text="With an app password that you make at the service."
          on={settings.imap}
          onChange={(imap) => set({ imap })}
        />
        <SwitchSetting
          title="Tell me when a mailbox is disconnected"
          text="On your phone, if notifications are on. The app itself always shows it."
          on={settings.tellLost}
          onChange={(tellLost) => set({ tellLost })}
        />
      </MoreChoices>
    </>
  );
}
