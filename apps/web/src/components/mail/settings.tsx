import { ArrowLeft, CaretRight, MagnifyingGlass, Plus } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { type FeatureName, featureInfo } from "@/lib/features";
import { findSettings, showSetting } from "@/lib/find-setting";
import { recently } from "@/lib/format";
import { forgetMail } from "@/lib/keep-mail";
import { serviceName, useIsPaused } from "@/lib/mail-service";
import { stopPush } from "@/lib/phone";
import { go } from "@/lib/routes";
import settings from "@/lib/settings-index.json";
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
import { SavedTextsPage } from "./saved-texts";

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

type Page = { id: string; name: string; feature?: FeatureName; box?: Mailbox };
const part = (id: FeatureName): Page => ({ id, name: featureInfo(id).name, feature: id });

/** Five groups. Only the pages of the one that is open are on the screen. */
function useGroups(): { id: string; name: string; pages: Page[] }[] {
  const { boxes } = useDesk();
  return [
    {
      id: "general",
      name: "The app",
      pages: [{ id: "general", name: "General" }, part("phone"), part("voice")],
    },
    {
      id: "sending",
      name: "Writing and sending",
      pages: [
        { id: "sending", name: "Sending" },
        { id: "texts", name: "Saved texts" },
        part("away"),
        part("followups"),
        part("health"),
      ],
    },
    {
      id: "mailboxes",
      name: "Mailboxes",
      pages: [
        { id: "mailboxes", name: "All mailboxes" },
        ...boxes.map((box) => ({ id: box.id, name: box.label, box })),
        part("screener"),
        part("services"),
        part("team"),
      ],
    },
    {
      id: "agent",
      name: "Agent and AI",
      pages: [
        { id: "agent", name: "What it may do" },
        { id: "memory", name: "Memory and skills" },
        { id: "tools", name: "Tools and services" },
        part("promises"),
        part("documents"),
        part("apps"),
      ],
    },
    {
      id: "features",
      name: "What you use",
      pages: [{ id: "features", name: "Turn things on or off" }, part("calendar"), part("people")],
    },
  ];
}

/** The pages are on their side. Choosing one is on yours, and the choice opens towards the page. */
export function Settings({ section }: { section: string | null }) {
  const { view } = useDesk();
  const groups = useGroups();
  const all = groups.flatMap((group) => group.pages);
  const { id: page, box, feature } = all.find((p) => p.id === section) ?? (all[0] as Page);
  const step = (by: 1 | -1) => {
    const next = all[all.findIndex((p) => p.id === page) + by];
    if (next) go("settings", next.id, { replace: true });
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
        <div className="pt-6 pr-5 pb-10 wide:hidden">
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
          <FeatureSettingsPage name={feature} />
        ) : page === "features" ? (
          <FeaturesOverview />
        ) : page === "sending" ? (
          <Sending />
        ) : page === "texts" ? (
          <SavedTextsPage />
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
  const features = useFeatures();
  const groups = useGroups();
  const [text, setText] = useState("");
  // On a phone nothing is open at first, and one group opens at a time.
  const [picked, setPicked] = useState<string | null>(null);
  const here = groups.find((group) => group.pages.some((p) => p.id === page))?.id ?? picked;
  const row = (on: boolean) =>
    clsx(
      "flex min-h-10 w-full items-center gap-2.5 rounded-r-lg pr-3 pl-5 text-left wide:pl-10",
      on ? "page font-semibold" : "hover:bg-hover",
    );
  return (
    <nav aria-label="Settings">
      <div className="mr-1 mb-3 ml-5 flex h-10 items-center gap-2 rounded-md border border-soft px-3 focus-within:outline-2 focus-within:outline-ink wide:ml-10">
        <MagnifyingGlass size={15} className="shrink-0 text-soft" aria-hidden="true" />
        <input
          type="search"
          aria-label="Find a setting"
          placeholder="Find a setting"
          className="min-w-0 flex-1 bg-transparent outline-none"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setText("");
            event.currentTarget.blur();
          }}
        />
      </div>
      {text.trim() ? (
        <Found text={text} groups={groups} />
      ) : (
        <ul>
          {groups.map((group) => (
            <li key={group.id}>
              <button
                type="button"
                aria-expanded={group.id === here}
                className={clsx(row(false), "text-lg", group.id === here && "font-semibold")}
                onClick={() =>
                  page === null
                    ? setPicked(group.id === here ? null : group.id)
                    : go("settings", group.pages[0]?.id)
                }
              >
                {group.name}
                <CaretRight
                  size={13}
                  className={clsx(
                    "ml-auto text-soft transition-transform",
                    group.id === here && "rotate-90",
                  )}
                  aria-hidden="true"
                />
              </button>
              {group.id === here && (
                <ul className="mb-2">
                  {group.pages.map(({ id, name, box, feature }) => (
                    <li key={id}>
                      <button
                        type="button"
                        aria-current={id === page ? "page" : undefined}
                        className={clsx(row(id === page), "pl-9! wide:pl-14!")}
                        onClick={() => go("settings", id)}
                      >
                        {box && <Dot box={box} />}
                        <span className="min-w-0 truncate">{name}</span>
                        {box && (box.syncState === "reconnect" || box.failing) && (
                          <span className="text-sm font-semibold text-ember">Needs a look</span>
                        )}
                        {feature && features?.[feature].on && (
                          <span className="ml-auto text-sm font-normal text-soft">On</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}

function Found({ text, groups }: { text: string; groups: ReturnType<typeof useGroups> }) {
  const pages = groups.flatMap((group) => group.pages);
  const boxPage = pages.find((p) => p.box)?.id;
  const words = text.trim().toLowerCase();
  const whole = pages.filter((p) => !p.box && p.name.toLowerCase().includes(words)).slice(0, 4);
  const found = findSettings(settings, text);
  const line = (key: string, name: string, where: string, run: () => void) => (
    <li key={key}>
      <button
        type="button"
        className="grid w-full rounded-r-lg py-1.5 pr-3 pl-5 text-left hover:bg-hover wide:pl-10"
        onClick={run}
      >
        <span className="font-semibold">{name}</span>
        <span className="truncate text-sm text-soft">{where}</span>
      </button>
    </li>
  );
  return (
    <ul>
      {whole.map((p) =>
        line(`page ${p.id}`, p.name, groups.find((g) => g.pages.includes(p))?.name ?? "", () =>
          go("settings", p.id),
        ),
      )}
      {found.map((s) =>
        line(
          `${s.page} ${s.title}`,
          s.title,
          s.page ? (pages.find((p) => p.id === s.page)?.name ?? "") : "On the page of each mailbox",
          () => showSetting({ title: s.title, page: s.page || (boxPage ?? "mailboxes") }),
        ),
      )}
      {!whole.length && !found.length && (
        <li className="px-5 py-2 text-soft wide:px-10">
          No setting has these words. Try another one, like "signature".
        </li>
      )}
    </ul>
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
