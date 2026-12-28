import { ArrowLeft, CaretRight, Plus } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { featureList } from "@/lib/features";
import { recently } from "@/lib/format";
import { forgetMail } from "@/lib/keep-mail";
import { serviceName, useIsPaused } from "@/lib/mail-service";
import { stopPush } from "@/lib/phone";
import { go } from "@/lib/routes";
import { may } from "@/lib/team";
import { type Mailbox, useTRPC } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { useKeys } from "@/lib/use-keys";
import { usePreferences, useUpdatePreferences } from "@/lib/use-preferences";
import { ConnectGmail } from "../connect-gmail";
import { FeatureSettingsPage } from "../features";
import { FeaturesOverview } from "../features/overview";
import { AddMailboxChoices } from "../features/services/add-mailbox";
import { AgentPage, MemoryPage, Title, ToolsPage } from "./agent-settings";
import { Acts } from "./answer";
import { Options, Setting, SwitchSetting } from "./controls";
import { Side, useDesk } from "./desk";
import { Dot, MailboxSelect, Tag } from "./mailbox";
import { MailboxPage, SharedSettings } from "./mailbox-settings";

const themes = [
  ["system", "Match my device"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const;
type Theme = (typeof themes)[number][0];

export function setTheme(theme: Theme) {
  if (theme === "system") {
    localStorage.removeItem("theme");
    delete document.documentElement.dataset.theme;
  } else {
    localStorage.setItem("theme", theme);
    document.documentElement.dataset.theme = theme;
  }
}

export async function signOut() {
  await Promise.all([forgetMail(), stopPush().catch(() => {})]);
  await authClient.signOut();
  window.location.assign("/");
}

const pages = [
  { id: "general", name: "General" },
  { id: "sending", name: "Sending" },
  { id: "mailboxes", name: "Mailboxes" },
  { id: "features", name: "Features" },
  { id: "agent", name: "Agent and AI" },
] as const;
const agentPages = [
  { id: "memory", name: "Memory and skills" },
  { id: "tools", name: "Tools and services" },
] as const;

/** The pages are on their side. Choosing one is on yours, and the choice opens towards the page. */
export function Settings({ section }: { section: string | null }) {
  const { boxes, view } = useDesk();
  const box = boxes.find((b) => b.id === section);
  const page = box
    ? box.id
    : ([...pages, ...agentPages, ...featureList].find((p) => p.id === section)?.id ?? "general");
  const order = pages.flatMap((p) => [
    p.id,
    ...(p.id === "mailboxes"
      ? boxes
      : p.id === "features"
        ? featureList
        : p.id === "agent"
          ? agentPages
          : []
    ).map((part) => part.id),
  ]);
  const feature = featureList.find((f) => f.id === page);
  const step = (by: 1 | -1) => {
    const next = order[order.indexOf(page) + by];
    if (next) go("settings", next, { replace: true });
  };
  useKeys(
    view.kind === "context"
      ? {
          j: () => step(1),
          ArrowDown: () => step(1),
          k: () => step(-1),
          ArrowUp: () => step(-1),
        }
      : {},
    1,
  );
  return (
    <div key={page} className="h-full overflow-y-auto">
      {!section && (
        <div className="pt-6 pr-5 wide:hidden">
          <h1 className="flare mb-4 px-5 text-3xl">Settings</h1>
          <Nav page={null} />
        </div>
      )}
      <div className={clsx("column arrive pt-6 pb-24 wide:pt-10", !section && "max-wide:hidden")}>
        <button
          type="button"
          className="btn btn-text mb-3 -ml-2.5 px-2.5 wide:hidden"
          onClick={() => go("settings")}
        >
          <ArrowLeft size={16} aria-hidden="true" /> Settings
        </button>
        {box ? (
          <MailboxPage box={box} />
        ) : feature ? (
          <FeatureSettingsPage name={feature.id} />
        ) : page === "features" ? (
          <FeaturesOverview />
        ) : page === "sending" ? (
          <Sending />
        ) : page === "mailboxes" ? (
          <Mailboxes />
        ) : page === "agent" ? (
          <AgentPage />
        ) : page === "memory" ? (
          <MemoryPage />
        ) : page === "tools" ? (
          <ToolsPage />
        ) : (
          <General />
        )}
      </div>
      <Side>
        <div className="flex min-h-0 flex-1 flex-col max-wide:hidden">
          <div className="min-h-0 flex-1 overflow-y-auto pt-5 pr-6 pb-4">
            <Nav page={page} />
          </div>
          <Acts>
            <button type="button" className="btn btn-text px-2" onClick={signOut}>
              Sign out
            </button>
          </Acts>
        </div>
      </Side>
    </div>
  );
}

function Nav({ page }: { page: string | null }) {
  const { boxes } = useDesk();
  const features = useFeatures();
  const row = (id: string) =>
    clsx(
      "flex min-h-10 w-full items-center gap-2.5 rounded-r-lg pr-3 pl-5 text-left text-lg wide:pl-10",
      id === page ? "page font-semibold" : "hover:bg-hover",
    );
  return (
    <nav aria-label="Settings">
      <ul>
        {pages.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              aria-current={p.id === page ? "page" : undefined}
              className={row(p.id)}
              onClick={() => go("settings", p.id)}
            >
              {p.name}
              <CaretRight size={13} className="ml-auto text-soft wide:hidden" aria-hidden="true" />
            </button>
            {p.id === "mailboxes" && (
              <ul className="mb-1">
                {boxes.map((box) => (
                  <li key={box.id}>
                    <button
                      type="button"
                      aria-current={box.id === page ? "page" : undefined}
                      className={clsx(row(box.id), "pl-10! text-base! wide:pl-16!")}
                      onClick={() => go("settings", box.id)}
                    >
                      <Dot box={box} />
                      <span className="min-w-0 truncate">{box.label}</span>
                      {(box.syncState === "reconnect" || box.failing) && (
                        <span className="text-sm font-semibold text-ember">Needs a look</span>
                      )}
                      <CaretRight
                        size={13}
                        className="ml-auto text-soft wide:hidden"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {p.id === "features" && (
              <ul className="mb-1">
                {featureList.map((part) => (
                  <li key={part.id}>
                    <button
                      type="button"
                      aria-current={part.id === page ? "page" : undefined}
                      className={clsx(row(part.id), "pl-10! text-base! wide:pl-16!")}
                      onClick={() => go("settings", part.id)}
                    >
                      {part.name}
                      {features?.[part.id].on && <span className="text-sm text-soft">On</span>}
                      <CaretRight
                        size={13}
                        className="ml-auto text-soft wide:hidden"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {p.id === "agent" && (
              <ul className="mb-1">
                {agentPages.map((part) => (
                  <li key={part.id}>
                    <button
                      type="button"
                      aria-current={part.id === page ? "page" : undefined}
                      className={clsx(row(part.id), "pl-10! text-base! wide:pl-16!")}
                      onClick={() => go("settings", part.id)}
                    >
                      {part.name}
                      <CaretRight
                        size={13}
                        className="ml-auto text-soft wide:hidden"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

function General() {
  const preferences = usePreferences();
  const { mutate } = useUpdatePreferences();
  const [theme, choose] = useState<Theme>(
    () => (localStorage.getItem("theme") as Theme | null) ?? "system",
  );
  return (
    <>
      <Title text="How the app looks and behaves, for all your mailboxes.">General</Title>
      <Setting title="Light or dark" text="Kept on this device.">
        <Options
          label="Light or dark"
          options={themes}
          value={theme}
          onChange={(next) => {
            choose(next);
            setTheme(next);
          }}
        />
      </Setting>
      <Setting
        title="After finishing a conversation"
        text="When you mark it done, snooze it or answer it outside Today."
      >
        <Options
          label="After finishing a conversation"
          options={
            [
              ["next", "Open the next one"],
              ["list", "Go back to the list"],
            ] as const
          }
          value={preferences.afterFinish}
          onChange={(afterFinish) => mutate({ afterFinish })}
        />
      </Setting>
      <Setting
        title="Pictures from the internet"
        text="Loading them can tell the sender that you opened the mail, and when. Pictures attached to a message always show."
      >
        <Options
          label="Pictures from the internet"
          options={
            [
              ["ask", "Ask each time"],
              ["always", "Always show"],
            ] as const
          }
          value={preferences.remoteImages}
          onChange={(remoteImages) => mutate({ remoteImages })}
        />
      </Setting>
    </>
  );
}

const undoTimes = [
  [0, "Off"],
  [10, "10 seconds"],
  [30, "30 seconds"],
  [60, "1 minute"],
] as const;

function Sending() {
  const preferences = usePreferences();
  const { mutate } = useUpdatePreferences();
  const { boxes } = useDesk();
  return (
    <>
      <Title text="For everything you send, from any mailbox.">Sending</Title>
      <Setting
        title="Time to take a message back"
        text={
          preferences.undoSeconds
            ? "Every message waits this long before it leaves. Press Z or Take it back to stop it."
            : "Messages leave at once and can't be taken back."
        }
      >
        <Options
          label="Time to take a message back"
          options={undoTimes}
          value={preferences.undoSeconds}
          onChange={(undoSeconds) => mutate({ undoSeconds })}
        />
      </Setting>
      {boxes.length > 1 && (
        <Setting
          title="New mail comes from"
          text="Used while all mailboxes are in view. With one mailbox in view, new mail comes from that one. Replies always leave from the address that got the mail."
          below
        >
          <MailboxSelect
            label="New mail comes from"
            value={preferences.defaultMailboxId ?? boxes[0]?.id ?? null}
            onChange={(defaultMailboxId) => mutate({ defaultMailboxId })}
            className="h-10! w-full max-w-[26rem] border border-soft"
          />
        </Setting>
      )}
      <SwitchSetting
        title="Follow what happens to new messages"
        text="Shows whether they are opened and which links are clicked. You can still turn it off for a single message. In some countries you have to tell people about it."
        on={preferences.trackByDefault}
        onChange={(trackByDefault) => mutate({ trackByDefault })}
      />
      <SwitchSetting
        title="Tell me when someone opens or clicks"
        text="A short message at the bottom of the screen. The Sent page shows everything either way."
        on={preferences.tellOpens}
        onChange={(tellOpens) => mutate({ tellOpens })}
      />
      <TrackingWay />
      <Setting
        title="Signatures"
        text="Each mailbox has its own. Open a mailbox to write or change it."
      >
        <button type="button" className="link" onClick={() => go("settings", "mailboxes")}>
          Go to mailboxes
        </button>
      </Setting>
    </>
  );
}

/** Whether other people's mail apps can report back to this server, and how. */
function TrackingWay() {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.server.queryOptions(undefined, { refetchInterval: 30_000 }));
  if (!data) return null;
  const { canTrack, tracking } = data;
  return (
    <Setting
      title="Connection for opens and clicks"
      text={
        !canTrack
          ? "Not connected. This app runs on your own computer, where other people's mail apps can't reach it, so opens and clicks stay unknown. The README explains how to add the small relay that solves this. Failed deliveries and answers are seen without it."
          : !tracking.relay
            ? "Connected. This server has a public address."
            : tracking.problem
              ? "The relay does not answer right now. It keeps what it sees for 30 days, so nothing is lost."
              : `Connected through your relay${tracking.readAt ? `, last checked ${recently(tracking.readAt)}` : ""}.`
      }
    >
      {null}
    </Setting>
  );
}

/** What is known about the connection, in a few words. */
export function mailboxState(box: Mailbox, paused = false) {
  if (box.provider === "sample") return { text: "Sample mail. Nothing is really sent." };
  if (paused) return { text: "Paused, because Other mail services is off." };
  if (box.syncState === "reconnect")
    return {
      text: `Access has ended. New mail won't arrive until ${box.ownerName ? `${box.ownerName} connects it` : "you connect"} again.`,
      bad: true,
    };
  if (box.failing)
    return {
      text: `${box.problem ?? `${serviceName(box)} isn't answering.`} Trying again by itself.`,
      bad: true,
    };
  if (box.syncState === "importing")
    return { text: `Bringing in older mail, ${box.importedThreads.toLocaleString()} so far` };
  return { text: box.syncedAt ? `Up to date, checked ${recently(box.syncedAt)}` : "Connected" };
}

function Mailboxes() {
  const { boxes } = useDesk();
  const isPaused = useIsPaused();
  return (
    <>
      <Title text="See them together or one at a time with the switcher at the top left. Open one here to change only that one.">
        Mailboxes
      </Title>
      <ul className="border-t">
        {boxes.map((box) => {
          const state = mailboxState(box, isPaused(box));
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
                  </span>
                  <span
                    className={clsx(
                      "mt-1 block",
                      state.bad ? "font-medium text-ember" : "text-soft",
                    )}
                  >
                    {box.ownerName && `Shared by ${box.ownerName}. `}
                    {state.text}
                    {!box.inCombined && !state.bad && ". Left out of All mailboxes"}
                  </span>
                </span>
                <CaretRight size={15} className="shrink-0 text-soft" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <AddMailbox />
      {boxes.filter((box) => may(box, "manage")).length > 1 && (
        <section className="mt-14">
          <h2 className="flare text-2xl">Change all of them together</h2>
          <p className="mt-1.5 mb-5 max-w-[62ch] text-pretty text-soft">
            A choice here applies to every mailbox you manage. How you write, things to remember and
            signatures are different for each, so they are only on a mailbox's own page.
          </p>
          <SharedSettings boxes={boxes.filter((box) => may(box, "manage"))} />
        </section>
      )}
    </>
  );
}

function AddMailbox() {
  const trpc = useTRPC();
  const { boxes, pickMailbox } = useDesk();
  const others = useFeatures()?.services.on;
  const { data: welcome } = useQuery(trpc.welcome.queryOptions());
  const samples = boxes.filter((box) => box.provider === "sample").length;
  const another = useMutation(
    trpc.addSampleMailbox.mutationOptions({
      onSuccess: ({ id }) => {
        pickMailbox(id);
        window.location.assign("/mail/today");
      },
    }),
  );
  if (others)
    return (
      <div className="mt-10">
        <AddMailboxChoices />
      </div>
    );
  return (
    <div className="mt-6 grid justify-items-start gap-3">
      <div className="flex flex-wrap items-start gap-2">
        {welcome?.google && <ConnectGmail>Add another mailbox</ConnectGmail>}
        {welcome?.sampleMailbox && samples === 1 && samples === boxes.length && (
          <button
            type="button"
            className="btn btn-line"
            disabled={another.isPending}
            onClick={() => another.mutate({ another: true })}
          >
            <Plus size={14} weight="bold" aria-hidden="true" /> Add another sample mailbox
          </button>
        )}
      </div>
      <p className="max-w-[62ch] text-pretty text-soft">
        {welcome?.google
          ? samples
            ? "Your real mail takes the place of the sample."
            : "Google asks which account to add. Nothing in Gmail changes until you do something here."
          : "Gmail isn't set up on this server. Whoever runs it can turn it on."}{" "}
        <button type="button" className="link" onClick={() => go("settings", "services")}>
          Outlook and other services
        </button>{" "}
        can be turned on too.
      </p>
      {another.isError && (
        <p role="alert" className="font-medium text-ember">
          {another.error.message}
        </p>
      )}
    </div>
  );
}
