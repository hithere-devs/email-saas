import { useEffect, useRef, useState } from "react";

const steps = [
  "Look up what each of them asked for",
  "Write one email to each, about that",
  "Have every email checked, then send",
];

type Tester = {
  name: string;
  address: string;
  /** What the email to them says. */
  wrote: string;
  isNew?: boolean;
  /** What the second reader found in the first version. */
  slip?: { quote: string; why: string };
};
const testers: Tester[] = [
  {
    name: "Field Notes",
    address: "hello@fieldnotes.example",
    wrote:
      "You asked for a second seat. Bring a colleague on Thursday and we'll set it up together.",
    isNew: true,
  },
  {
    name: "Daniel Osei",
    address: "daniel@osei.example",
    wrote: "The CSV export you asked for is in. I'd like to show it to you on Thursday.",
    slip: { quote: "Excel export", why: "Daniel asked for CSV." },
  },
  {
    name: "Priya Nair",
    address: "priya@lumen.example",
    wrote: "You wanted a dark theme. It's ready, and you can see it on Thursday.",
  },
  {
    name: "Aiko Mori",
    address: "aiko@mori.example",
    wrote: "Your question about shared folders is first on the list for Thursday.",
  },
];

/** A plan of the agent, small enough to try on the front page. Nothing here is sent anywhere. */
export function TryPlan() {
  const [stage, setStage] = useState<"plan" | "sent" | "changed">("plan");
  const [without, setWithout] = useState<string[]>([]);
  const title = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const chosen = testers.filter((t) => !without.includes(t.address));
  const emails = `${chosen.length} ${chosen.length === 1 ? "email" : "emails"}`;
  const strangers = chosen.filter((t) => t.isNew).length;

  const go = (to: typeof stage) => {
    moved.current = true;
    setStage(to);
  };
  // The button that was pressed is gone, so whoever uses a keyboard goes on from the new title.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the stage changes
  useEffect(() => {
    if (moved.current) title.current?.focus({ preventScroll: true });
  }, [stage]);

  return (
    <section aria-label="Try a plan of the agent, with made-up people">
      <p className="px-1 text-soft">You wrote</p>
      <p className="mt-1 px-1 text-xl leading-normal text-pretty">
        Invite everyone who tested the beta to the call on Thursday. Mention what each of them asked
        for.
      </p>
      <div key={stage} className="sheet arrive mt-6 rounded-lg px-6 pt-5 pb-6 shadow-sheet">
        {stage === "plan" && (
          <>
            <h3 ref={title} tabIndex={-1} className="flare text-2xl outline-none">
              Do you agree with this plan?
            </h3>
            <ol className="mt-3 grid gap-1 text-lg">
              {steps.map((step, i) => (
                <li key={step} className="flex gap-2.5 text-pretty">
                  <span aria-hidden="true" className="w-4 shrink-0 text-soft">
                    {i + 1}
                  </span>
                  {step}
                </li>
              ))}
            </ol>
            <div className="mt-4 border-t pt-3.5">
              <p className="text-lg font-semibold">
                {chosen.length
                  ? `Up to ${emails}, only to ${chosen.length === 1 ? "this address" : `these ${chosen.length} addresses`}`
                  : "No emails"}
              </p>
              {strangers > 0 && (
                <p className="mt-0.5 text-ember">
                  You never wrote to {strangers === chosen.length ? "it" : "1 of them"} before.
                </p>
              )}
              <ul className="mt-2">
                {testers.map((t) => {
                  const on = !without.includes(t.address);
                  return (
                    <li key={t.address}>
                      <label className="-mx-2 flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-hover">
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 accent-go"
                          checked={on}
                          onChange={() =>
                            setWithout((now) =>
                              on
                                ? [...now, t.address]
                                : now.filter((address) => address !== t.address),
                            )
                          }
                        />
                        <span className={`min-w-0 truncate ${on ? "" : "text-soft line-through"}`}>
                          <span className="font-medium">{t.name}</span>{" "}
                          <span className="text-soft">{t.address}</span>
                        </span>
                        {t.isNew && (
                          <span className="ml-auto shrink-0 text-sm text-ember">New</span>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-go px-4"
                disabled={!chosen.length}
                onClick={() => go("sent")}
              >
                Go ahead with this plan
              </button>
              <button type="button" className="btn btn-line px-4" onClick={() => go("changed")}>
                Not like this
              </button>
            </div>
          </>
        )}
        {stage === "sent" && (
          <>
            <h3 ref={title} tabIndex={-1} className="flare text-2xl outline-none">
              {chosen.length === 1 ? "1 email, sent" : `${emails}, no two the same`}
            </h3>
            <ul className="mt-4 border-t">
              {chosen.map((t) => (
                <li key={t.address} className="border-b py-3.5">
                  <p className="font-semibold">{t.name}</p>
                  <p className="mt-0.5 text-lg leading-normal text-pretty">{t.wrote}</p>
                  {t.slip && (
                    <p className="mt-2 rounded-md bg-hover px-3 py-2 text-pretty">
                      <span className="font-semibold">Corrected by the second reader:</span>{" "}
                      <q className="font-medium text-ember">{t.slip.quote}</q>{" "}
                      <span className="text-soft">{t.slip.why}</span>
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-line mt-5 px-4" onClick={() => go("plan")}>
              See the plan again
            </button>
          </>
        )}
        {stage === "changed" && (
          <>
            <h3 ref={title} tabIndex={-1} className="flare text-2xl outline-none">
              Then nothing is sent
            </h3>
            <p className="mt-3 text-lg leading-normal text-pretty">
              Say what should be different, in your own words, and it comes back with a new plan.
            </p>
            <button type="button" className="btn btn-line mt-5 px-4" onClick={() => go("plan")}>
              See the plan again
            </button>
          </>
        )}
      </div>
      <p className="mt-4 px-1 text-soft">
        An example with made-up people. Nothing leaves this page.
      </p>
    </section>
  );
}
