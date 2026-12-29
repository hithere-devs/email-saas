import { lazy, Suspense } from "react";
import { type FeatureName, featureInfo } from "@/lib/features";
import { go } from "@/lib/routes";
import { useFeature } from "@/lib/use-features";
import { Switch } from "../mail/controls";
import { ListSkeleton } from "../mail/thread-list";

/* Each one is loaded when it is opened, so features that are off cost nothing. */
const settings: Record<FeatureName, React.ComponentType> = {
  followups: lazy(() =>
    import("./followups/settings").then((m) => ({ default: m.FollowupsSettings })),
  ),
  calendar: lazy(() =>
    import("./calendar/settings").then((m) => ({ default: m.CalendarSettings })),
  ),
  people: lazy(() => import("./people/settings").then((m) => ({ default: m.PeopleSettings }))),
  health: lazy(() => import("./health/settings").then((m) => ({ default: m.HealthSettings }))),
  documents: lazy(() =>
    import("./documents/settings").then((m) => ({ default: m.DocumentsSettings })),
  ),
  phone: lazy(() => import("./phone/settings").then((m) => ({ default: m.PhoneSettings }))),
  services: lazy(() =>
    import("./services/settings").then((m) => ({ default: m.ServicesSettings })),
  ),
  team: lazy(() => import("./team/settings").then((m) => ({ default: m.TeamSettings }))),
  promises: lazy(() =>
    import("./promises/settings").then((m) => ({ default: m.PromisesSettings })),
  ),
  screener: lazy(() =>
    import("./screener/settings").then((m) => ({ default: m.ScreenerSettings })),
  ),
  away: lazy(() => import("./away/settings").then((m) => ({ default: m.AwaySettings }))),
  voice: lazy(() => import("./voice/settings").then((m) => ({ default: m.VoiceSettings }))),
  apps: lazy(() => import("./apps/settings").then((m) => ({ default: m.AppsSettings }))),
};
const pages: Partial<Record<FeatureName, React.ComponentType<{ part: string | null }>>> = {
  followups: lazy(() => import("./followups/page").then((m) => ({ default: m.FollowupsPage }))),
  calendar: lazy(() => import("./calendar/page").then((m) => ({ default: m.CalendarPage }))),
  people: lazy(() => import("./people/page").then((m) => ({ default: m.PeoplePage }))),
  health: lazy(() => import("./health/page").then((m) => ({ default: m.HealthPage }))),
  team: lazy(() => import("./team/page").then((m) => ({ default: m.TeamPage }))),
  promises: lazy(() => import("./promises/page").then((m) => ({ default: m.PromisesPage }))),
  screener: lazy(() => import("./screener/page").then((m) => ({ default: m.ScreenerPage }))),
};

/** The page of a feature, or how to turn it on when someone followed an old link. */
export function FeaturePage({ name, part }: { name: FeatureName; part: string | null }) {
  const { feature } = useFeature(name);
  const Page = pages[name];
  if (!feature || !Page) return <ListSkeleton />;
  if (!feature.on)
    return (
      <div className="column grid justify-items-start gap-4 pt-10">
        <h1 className="flare text-3xl">{featureInfo(name).name} is off</h1>
        <p className="text-lg text-soft">{featureInfo(name).line}</p>
        <button type="button" className="btn btn-go" onClick={() => go("settings", name)}>
          Set it up
        </button>
      </div>
    );
  return (
    <Suspense fallback={<ListSkeleton />}>
      <Page part={part} />
    </Suspense>
  );
}

/** Its page in the settings: the switch for the whole of it, then every choice. */
export function FeatureSettingsPage({ name }: { name: FeatureName }) {
  const { feature, turn } = useFeature(name);
  const info = featureInfo(name);
  const Choices = settings[name];
  return (
    <>
      <div className="mb-8 flex items-start gap-6">
        <div className="min-w-0 flex-1">
          <h1 className="flare text-3xl">{info.name}</h1>
          <p id="feature-line" className="mt-2 max-w-[62ch] text-lg text-pretty text-soft">
            {info.line}
          </p>
        </div>
        {feature && (
          <span className="flex items-center gap-3 pt-2 text-lg font-semibold">
            <span aria-hidden="true">{feature.on ? "On" : "Off"}</span>
            <Switch
              label={info.name}
              describedBy="feature-line"
              on={feature.on}
              onChange={(on) => turn(on)}
            />
          </span>
        )}
      </div>
      {feature?.on && info.place && (
        <button type="button" className="link mb-6" onClick={() => go(name as "followups")}>
          Open {name === "screener" ? "new senders" : info.name}
        </button>
      )}
      {feature && (
        <Suspense fallback={<ListSkeleton />}>
          {!feature.on && (
            <p className="mb-5 text-soft">
              Nothing below takes effect until you turn it on. You can set it up first.
            </p>
          )}
          <Choices />
        </Suspense>
      )}
    </>
  );
}
