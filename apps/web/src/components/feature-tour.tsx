import { useState } from "react";
import { type FeatureName, featureList } from "@/lib/features";
import { Switch } from "./mail/controls";

/**
 * What each feature adds, with made-up mail. A new feature has to be described here too, or the
 * types don't fit, so this page can't fall behind the app.
 */
const adds: Record<FeatureName, string> = {
  followups:
    "Nadia hasn't answered for four days. A second email is ready, shorter than the first.",
  calendar: "Three times you really have free, already in your reply to Jonas.",
  people: "Maya Chen: 48 emails since March. Your note says that Fridays are best for a call.",
  health: "Your domain has no DMARC record yet. This is the one to add.",
  documents: "“Notice period” is on page 7 of contract-v4.pdf.",
  phone: "Jonas needs an answer by Friday. The rest stays quiet until eight.",
  services: "Work is on Outlook, home on Gmail, the club on IMAP. All in one list.",
  team: "Ines is writing an answer to this one right now.",
  promises: "You told Maya you would send the final ad numbers. That's due tomorrow.",
  screener: "Two people wrote for the first time. If you say no, they don't find out.",
  away: "You're away until Monday. Nine people were told, once each.",
  voice: "“Tell Jonas that sixty days is fine.”",
  apps: "Claude read three conversations and left you a draft. Only you can send it.",
};

/** The switches of the app, to try out. What they add shows on your side. */
export function FeatureTour() {
  const [on, setOn] = useState<FeatureName[]>(["calendar", "promises", "apps"]);
  const columns = "lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]";
  const page = "px-5 sm:px-8 lg:pr-[3.5vw] lg:pl-[5vw]";
  const field = "lg:field lg:px-[3.5vw]";
  return (
    <section className="border-t">
      <div className={columns}>
        <div className={`pt-20 pb-12 lg:pt-32 ${page}`}>
          <h2 className="flare max-w-[14em] text-[clamp(2rem,3.6vw,3.25rem)]">
            Turn on what you want, and nothing else
          </h2>
          <p className="mt-5 max-w-[34rem] text-xl leading-normal text-pretty text-soft">
            These start off, and do nothing until you say so. Each has settings of its own. Try a
            few switches to see what they add.
          </p>
        </div>
        <div className={`flex items-end max-lg:hidden ${field}`}>
          <p className="pb-4 text-soft">
            What you'd see, with {on.length} of {featureList.length} turned on
          </p>
        </div>
      </div>
      <ul className="max-lg:pb-20">
        {featureList.map(({ id, name, line }) => {
          const active = on.includes(id);
          return (
            <li key={id} className={columns}>
              <div className={page}>
                <div className="flex h-full items-center gap-6 border-t py-4">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-xl font-semibold">{name}</h3>
                    <p id={`tour-${id}`} className="mt-0.5 text-lg text-pretty text-soft">
                      {line}
                    </p>
                  </div>
                  <Switch
                    label={name}
                    describedBy={`tour-${id}`}
                    on={active}
                    onChange={(next) =>
                      setOn((now) => (next ? [...now, id] : now.filter((f) => f !== id)))
                    }
                  />
                </div>
              </div>
              <div aria-live="polite" className={`max-lg:px-5 max-lg:sm:px-8 ${field}`}>
                <div className="flex h-full items-center">
                  {active && (
                    <p className="arrive text-lg text-pretty lg:max-w-[28rem] lg:text-xl lg:leading-snug max-lg:field max-lg:mb-4 max-lg:w-full max-lg:rounded-lg max-lg:px-4 max-lg:py-3">
                      {adds[id]}
                    </p>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <div aria-hidden="true" className={`max-lg:hidden ${columns}`}>
        <div className={page}>
          <div className="h-24 border-t" />
        </div>
        <div className={field} />
      </div>
    </section>
  );
}
