import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { isOther, isReal, serviceName, useIsPaused } from "@/lib/mail-service";
import { go } from "@/lib/routes";
import { may, roleNames } from "@/lib/team";
import { type Mailbox, type MailboxColor, useTRPC } from "@/lib/trpc";
import { usePreferences } from "@/lib/use-preferences";
import { type MailboxPatch, useUpdateMailbox } from "@/lib/use-update-mailbox";
import { ConnectAgain } from "../features/services/connect-again";
import { ServiceMailboxSettings } from "../features/services/mailbox";
import { Editable, Options, Setting, Stepper, SwitchSetting } from "./controls";
import { useDesk } from "./desk";
import { Dot } from "./mailbox";
import { mailboxState } from "./settings";

const colors: MailboxColor[] = ["plum", "sea", "sun", "rose", "sky", "leaf", "clay", "stone"];

/** Says which mailboxes have what, when they are not the same. */
const different = (boxes: Mailbox[], say: (box: Mailbox) => string) =>
  new Set(boxes.map(say)).size > 1
    ? `Different now: ${boxes.map((box) => `${box.label} ${say(box)}`).join(", ")}.`
    : null;

/** What can be the same everywhere. Used for one mailbox, and for all of them together. */
export function SharedSettings({ boxes }: { boxes: Mailbox[] }) {
  const { mutate } = useUpdateMailbox();
  const [first] = boxes;
  if (!first) return null;
  const change = (patch: MailboxPatch, only = boxes) =>
    mutate({ ids: only.map((box) => box.id), patch });
  const real = boxes.filter(isReal);
  const names = [...new Set(real.map(serviceName))];
  const there = names.length === 1 ? `in ${names[0]}` : "at the mail service";
  const onOff = different(boxes, (box) => (box.autopilotOn ? "on" : "off"));
  const days = different(boxes, (box) => `${box.followUpDays}`);
  const after = different(real, (box) => (box.archiveOnDone ? "archives" : "keeps it"));
  return (
    <>
      <SwitchSetting
        title="Autopilot"
        text={
          onOff ??
          "Reads new mail, sorts it, writes answers and follows up. It never sends or deletes by itself."
        }
        on={boxes.every((box) => box.autopilotOn)}
        onChange={(autopilotOn) => change({ autopilotOn })}
      />
      <Setting
        title="Follow up when nobody answers"
        text={
          days
            ? `${days} Changing it sets the same for all.`
            : "Autopilot writes a nudge after this long and puts it in Today. You decide whether to send it."
        }
      >
        <Stepper
          label="Days before a follow-up"
          value={first.followUpDays}
          min={1}
          max={10}
          unit={["day", "days"]}
          onChange={(followUpDays) => change({ followUpDays })}
        />
      </Setting>
      {real.length > 0 && (
        <Setting
          title={`When you mark mail done, ${there}`}
          text={after ?? "Here it always moves to Done."}
        >
          <Options
            label={`When you mark mail done, ${there}`}
            options={
              [
                ["keep", "Keep it, marked read"],
                ["archive", "Archive it"],
              ] as const
            }
            value={after ? ("mixed" as "keep") : real[0]?.archiveOnDone ? "archive" : "keep"}
            onChange={(next) => change({ archiveOnDone: next === "archive" }, real)}
          />
        </Setting>
      )}
    </>
  );
}

/** Everything about one mailbox. Nothing written here is used for another one. */
export function MailboxPage({ box }: { box: Mailbox }) {
  const state = mailboxState(box, useIsPaused()(box));
  return (
    <>
      <h1 className="flare flex items-center gap-3 text-3xl">
        <span className="flex text-xl">
          <Dot box={box} />
        </span>
        <span className="min-w-0 truncate">{box.label}</span>
      </h1>
      <p className="mt-2 text-lg text-soft">
        <span className="font-medium text-ink">{box.address}</span>.{" "}
        <span className={state.bad ? "font-medium text-ember" : ""}>{state.text}</span>
      </p>
      {box.ownerName && (
        <p className="mt-1 text-lg text-soft">
          {box.ownerName} shares it with you. {roleNames[box.right]}.{" "}
          <button type="button" className="link" onClick={() => go("settings", "team")}>
            Your place in it
          </button>
        </p>
      )}
      {/* The others ask for their password further down on this page. */}
      {box.syncState === "reconnect" && box.provider !== "imap" && box.right === "own" && (
        <div className="mt-4">
          <ConnectAgain box={box} className="btn btn-go" />
        </div>
      )}
      {may(box, "manage") ? (
        <Manage box={box} />
      ) : (
        <div className="mt-7">
          <InCombined box={box} />
        </div>
      )}
      {box.right === "own" && <Remove box={box} />}
    </>
  );
}

function InCombined({ box }: { box: Mailbox }) {
  const { mutate } = useUpdateMailbox();
  return (
    <SwitchSetting
      title="Show it in All mailboxes"
      text="Off keeps its mail out of the combined view. You can still open it on its own."
      on={box.inCombined}
      onChange={(inCombined) => mutate({ ids: [box.id], patch: { inCombined } })}
    />
  );
}

function Manage({ box }: { box: Mailbox }) {
  const { boxes } = useDesk();
  const { mutate, mutateAsync } = useUpdateMailbox();
  const save = (patch: MailboxPatch) => mutateAsync({ ids: [box.id], patch });
  return (
    <>
      <div className="mt-7">
        <Setting title="Name" text="Shown in the switcher and on every tag.">
          <Editable
            label="Name"
            oneLine
            maxLength={24}
            value={box.label}
            onSave={(label) => save({ label })}
          />
        </Setting>
        <Setting title="Colour" below>
          <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-2">
            {colors.map((color) => (
              <label
                key={color}
                className="cursor-pointer rounded-md p-1.5 outline-soft hover:bg-hover has-checked:outline-2 has-focus-visible:outline-2 has-focus-visible:outline-ink"
              >
                <input
                  type="radio"
                  name="color"
                  className="sr-only"
                  aria-label={color}
                  checked={box.color === color}
                  onChange={() => mutate({ ids: [box.id], patch: { color } })}
                />
                <span data-color={color} className="tag text-sm!">
                  {box.label}
                </span>
              </label>
            ))}
          </div>
        </Setting>
        {boxes.length > 1 && <InCombined box={box} />}
        <SharedSettings boxes={[box]} />
        {box.provider === "gmail" && box.right === "own" && (
          <Setting
            title="How much older mail is kept here"
            text="Search looks through all of Gmail when you ask it to, whatever you choose here. Keeping more makes it instant and lets the agent find it. All of it can take hours to come in."
            below
          >
            <Options
              label="How much older mail is kept here"
              options={keep}
              value={box.importDays as 90}
              onChange={(importDays) => mutate({ ids: [box.id], patch: { importDays } })}
            />
          </Setting>
        )}
      </div>
      {isOther(box) && box.right === "own" && <ServiceMailboxSettings box={box} />}

      <h2 className="flare mt-14 text-2xl">Only for this mailbox</h2>
      <p className="mt-1.5 mb-5 max-w-[62ch] text-pretty text-soft">
        How you write, things to remember and the signature are never used for another mailbox.
      </p>
      <Setting
        title="How you write"
        below
        text={
          box.styleBy === "person"
            ? "In your own words. Empty it and autopilot goes back to learning from the mail you send."
            : box.styleBy === "model"
              ? "Learned from the mail you've sent. Change it and it stays the way you wrote it."
              : "Autopilot fills this in once it has read enough of the mail you've sent. You can write it yourself instead."
        }
      >
        <Editable
          label="How you write"
          value={box.style}
          placeholder="Short. First names. No exclamation marks."
          emptyLabel="Learn it from my mail"
          onSave={(style) => save({ style })}
        />
      </Setting>
      <Lessons box={box} />
      <Setting
        title="Things to remember"
        below
        text="Facts autopilot and the agent should know when they write for you here."
      >
        <Editable
          label="Things to remember"
          value={box.about}
          placeholder="I don't take calls before 11. I'm away 24 to 28 December."
          onSave={(about) => save({ about })}
        />
      </Setting>
      <Setting
        title="Signature"
        below
        text="Added under new mail and replies. You see it before anything is sent."
      >
        <Editable
          label="Signature"
          value={box.signature}
          maxLength={1000}
          placeholder={`${box.name}\n${box.address}`}
          onSave={(signature) => save({ signature })}
        />
      </Setting>
    </>
  );
}

const keep = [
  [90, "3 months"],
  [365, "1 year"],
  [1095, "3 years"],
  [0, "All of it"],
] as const;

/** What it learned from changes to texts it wrote. Everyone who writes from a mailbox has their own. */
function Lessons({ box }: { box: Mailbox }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data } = useQuery(trpc.lessons.queryOptions());
  const { mutateAsync } = useMutation(
    trpc.saveLessons.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.lessons.pathKey() }),
    }),
  );
  const { learnEdits } = usePreferences();
  const text = data?.find((l) => l.mailboxId === box.id)?.text ?? "";
  if (!data || (!text && !learnEdits)) return null;
  return (
    <Setting
      title="What it learned from your changes"
      below
      text={
        text
          ? "You changed texts that were written for you. This is what they had in common, and the next ones follow it."
          : "After you have changed a few texts that were written for you, what they have in common shows up here."
      }
    >
      <Editable
        label="What it learned from your changes"
        value={text}
        maxLength={1500}
        placeholder="Nothing yet. You can also write something here yourself."
        emptyLabel="Forget it all"
        onSave={(next) => mutateAsync({ mailboxId: box.id, text: next })}
      />
    </Setting>
  );
}

function Remove({ box }: { box: Mailbox }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { boxes, only, pickMailbox } = useDesk();
  const [asking, setAsking] = useState(false);
  const real = isReal(box);
  const name = serviceName(box);
  const remove = useMutation(
    trpc.removeMailbox.mutationOptions({
      onSuccess: () => {
        if (boxes.length === 1) return window.location.assign("/mail");
        if (only?.id === box.id) pickMailbox(null);
        go("settings", "mailboxes", { replace: true });
        queryClient.invalidateQueries();
        toast(real ? `${box.label} is disconnected` : `${box.label} is deleted`);
      },
    }),
  );
  return (
    <Setting
      title={real ? "Disconnect this mailbox" : "Delete this mailbox"}
      below={asking}
      text={
        real
          ? `Its mail, rules and settings leave this app and the access to ${name} ends. Everything at ${name} stays.`
          : "Deletes the mailbox and its sample mail from here."
      }
    >
      {asking ? (
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            className="btn btn-go"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ id: box.id })}
          >
            {real ? `Disconnect ${box.label}` : `Delete ${box.label}`}
          </button>
          <button type="button" className="btn btn-text" onClick={() => setAsking(false)}>
            Keep it
          </button>
          {remove.isError && (
            <p role="alert" className="font-medium text-ember">
              That did not work. Try again.
            </p>
          )}
        </div>
      ) : (
        <button type="button" className="btn btn-line" onClick={() => setAsking(true)}>
          {real ? "Disconnect" : "Delete"}
        </button>
      )}
    </Setting>
  );
}
