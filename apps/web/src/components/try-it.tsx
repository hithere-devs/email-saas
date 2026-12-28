import { useEffect, useRef, useState } from "react";
import { OpenSample } from "./open-sample";

const mails = [
  {
    from: "Maya Chen",
    ask: "Approve the $10,500 budget",
    due: "By 5pm tomorrow",
    pressing: true,
    wrote:
      "Done. I moved two of the ad weeks to partner posts, which brings us to $10,500. I need a final yes by tomorrow at 5pm so legal can review it in time.",
    answers: [
      [
        "Approve it",
        "Hi Maya,\n\nApproved at $10,500. Thanks for trimming the ad spend. Please go ahead and send it to legal.\n\nSam",
      ],
      [
        "Ask for a breakdown",
        "Hi Maya,\n\nThis is close. Before I say yes, could you send me the split between ads and partner posts?\n\nSam",
      ],
    ],
  },
  {
    from: "Jonas Weber",
    ask: "Choose 30 or 60 days' notice",
    due: "By Friday",
    pressing: false,
    wrote:
      "Clause 4 is the only open point. We can give either 30 or 60 days' notice. I'd suggest 60. Last time the supplier needed seven weeks to hand everything over.",
    answers: [
      [
        "60 days",
        "Hi Jonas,\n\nLet's go with 60 days, for the reason you gave. Please send the final copy over for signature.\n\nSam",
      ],
      [
        "30 days",
        "Hi Jonas,\n\nLet's keep it at 30 days. I'd like the flexibility this time.\n\nSam",
      ],
    ],
  },
  {
    from: "Leela Rivera",
    ask: "Say if you're coming on Sunday",
    due: null,
    pressing: false,
    wrote:
      "Lunch at one on Sunday. Your cousins are coming too. Will you be there? And can you bring something sweet?",
    answers: [
      ["I'll be there", "I'll be there at one. I'll bring dessert.\n\nLove,\nSam"],
      [
        "Can't make it",
        "I'm sorry, I can't make it this Sunday. Save me some leftovers?\n\nLove,\nSam",
      ],
    ],
  },
] as const;

/** Today, small enough to try on the front page. Nothing here is sent anywhere. */
export function TryIt({ sample }: { sample: boolean }) {
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [presses, setPresses] = useState(0);
  const send = useRef<HTMLButtonElement>(null);
  const mail = mails[at];

  const pick = (index: number) => {
    setPicked(index);
    setPresses((n) => n + 1);
  };
  const next = () => {
    setPresses((n) => n + 1);
    setPicked(null);
    setAt((n) => n + 1);
  };
  useEffect(() => {
    if (picked !== null) send.current?.focus({ preventScroll: true });
  }, [picked]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const index = Number(event.key) - 1;
      if (!mails[at]?.answers[index]) return;
      setPicked(index);
      setPresses((n) => n + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at]);

  if (!mail)
    return (
      <div className="arrive">
        <p className="flare text-[clamp(2.5rem,5vw,4rem)] leading-none">Nothing needs you</p>
        <p className="mt-4 max-w-[26rem] text-xl text-soft">
          Three emails answered with {presses} {presses === 1 ? "press" : "presses"}. The sample
          inbox works the same way, with the rest of the app around it.
        </p>
        <div className="mt-6 flex flex-wrap items-start gap-2">
          {sample && <OpenSample className="btn btn-go h-11 px-5">Try the sample inbox</OpenSample>}
          <button
            type="button"
            className="btn btn-text h-11 px-4"
            onClick={() => {
              setAt(0);
              setPresses(0);
            }}
          >
            Start again
          </button>
        </div>
      </div>
    );
  return (
    <section aria-label="Try it with made-up mail">
      <div key={mail.from} className="arrive">
        <div className="sheet rounded-lg px-6 pt-5 pb-6 shadow-sheet">
          <p className="text-soft">
            <span className="font-semibold text-ink">{mail.from}</span> wants you to
          </p>
          <h2 className="flare mt-1 text-[1.75rem]">{mail.ask}</h2>
          {mail.due && (
            <p className={`mt-1.5 font-semibold ${mail.pressing ? "text-ember" : ""}`}>
              {mail.due}
            </p>
          )}
          <p className="mt-3.5 text-lg leading-normal text-pretty">{mail.wrote}</p>
        </div>
        <ul className="mt-3 grid grid-cols-1 gap-1">
          {mail.answers.map(([label, text], index) =>
            picked === index ? (
              <li key={label} className="sheet rounded-lg px-6 pt-4 pb-4 shadow-sheet">
                <p className="flex items-center gap-3 font-semibold">
                  <span aria-hidden="true" className="key max-lg:hidden">
                    {index + 1}
                  </span>
                  {label}
                </p>
                <p className="mt-3 text-lg leading-normal whitespace-pre-wrap">{text}</p>
                <button ref={send} type="button" className="btn btn-go mt-4 px-4" onClick={next}>
                  Send{" "}
                  <span aria-hidden="true" className="key opacity-80 max-lg:hidden">
                    Enter
                  </span>
                </button>
              </li>
            ) : (
              <li key={label}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 rounded-lg px-6 py-3 text-left hover:bg-hover active:translate-y-px"
                  onClick={() => pick(index)}
                >
                  <span aria-hidden="true" className="key max-lg:hidden">
                    {index + 1}
                  </span>
                  <span className="shrink-0 text-lg font-semibold">{label}</span>
                  <span className="min-w-0 truncate text-soft">
                    {text.split("\n\n").slice(1).join(" ")}
                  </span>
                </button>
              </li>
            ),
          )}
        </ul>
      </div>
    </section>
  );
}
