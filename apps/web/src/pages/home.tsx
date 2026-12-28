import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Logo } from "@/components/logo";
import { OpenSample } from "@/components/open-sample";
import { TryIt } from "@/components/try-it";
import { useTRPC } from "@/lib/trpc";
import { usePageTitle } from "@/lib/use-page-title";

const REPO = "https://github.com/hithere-devs/email-saas";
const gutter = "px-5 sm:px-8 lg:px-[5vw]";

/** Louder means it needs more from you, here and in the app. */
const lanes = [
  {
    name: "Reply",
    size: "text-[clamp(3.5rem,8vw,7rem)]",
    text: "Someone needs an answer or a decision. You see the request and its deadline, with answers ready.",
    example: "Approve the $10,500 budget",
  },
  {
    name: "Waiting",
    size: "text-[clamp(2.5rem,5vw,4.25rem)]",
    text: "You asked and they went quiet. After a few days a nudge is written for you.",
    example: "Waiting on Nadia for the draft post",
  },
  {
    name: "Read",
    size: "text-[clamp(1.75rem,3vw,2.5rem)]",
    text: "Worth knowing, nothing to do. Bookings, notes and statements, each cut to a sentence.",
    example: "Flight SK 482 leaves at 08:40",
  },
  {
    name: "Rest",
    size: "text-xl",
    text: "Newsletters and offers. Skim them once a day, or stop a sender for good.",
    example: "Winter sale: 30% off lamps",
  },
];

const log = [
  ["06:12", "Read 14 new messages. Three need you, and their answers are ready."],
  [
    "06:14",
    'Marked "Build passed" done, because of your rule "Build notices can go unless one failed".',
  ],
  ["06:15", "Wrote a nudge to Nadia. She has been quiet for three days."],
  ["06:15", 'Left "Build failed on main" where it was. Your rule says failures stay.'],
];

export function Home() {
  usePageTitle();
  const trpc = useTRPC();
  // Assume the sample is there, so the main button does not change under the reader's cursor.
  const sample = useQuery(trpc.welcome.queryOptions()).data?.sampleMailbox ?? true;
  return (
    <div className="overflow-x-clip">
      <main>
        <section className="grid lg:min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,0.92fr)]">
          <div className={`flex flex-col pb-12 lg:pb-16 ${gutter}`}>
            <header className="flex h-20 items-center justify-between">
              <Logo />
              <Link className="btn btn-text lg:hidden" to="/sign-in">
                Sign in
              </Link>
            </header>
            <div className="my-auto pt-8 lg:pt-0">
              <h1 className="flare max-w-[7em] text-[clamp(3.25rem,6.4vw,6.25rem)] leading-[0.95] tracking-[-0.03em]">
                <span className="block">They ask.</span> You pick an answer.
              </h1>
              <p className="mt-7 max-w-[33rem] text-xl leading-normal text-pretty text-soft">
                Hithere Mail reads each message, works out what it wants, and writes the replies.
                You pick one, check the words, and send.
              </p>
              <div className="mt-8 flex flex-wrap items-start gap-2">
                {sample ? (
                  <OpenSample className="btn btn-go h-12 px-6 text-lg">
                    Try the sample inbox
                  </OpenSample>
                ) : (
                  <Link className="btn btn-go h-12 px-6 text-lg" to="/sign-in">
                    Open your mail
                  </Link>
                )}
                <a className="btn btn-line h-12 px-6 text-lg" href={REPO}>
                  Get the code
                </a>
              </div>
              <p className="mt-5 max-w-[33rem] text-soft">
                This is an early version. It works with Gmail and with mail services that have IMAP.
                Outlook is new. The sample uses made-up mail.
              </p>
            </div>
          </div>
          <div className="field flex flex-col px-3 pb-10 sm:px-8 lg:px-[3.5vw]">
            <nav className="hidden h-20 items-center justify-end gap-1 lg:flex">
              <a className="btn btn-text text-ink" href={REPO}>
                GitHub
              </a>
              <Link className="btn btn-text text-ink" to="/sign-in">
                Sign in
              </Link>
            </nav>
            <div className="my-auto w-full max-w-[36rem] self-center pt-10 lg:min-h-[33rem] lg:pt-0">
              <TryIt sample={sample} />
            </div>
          </div>
        </section>

        <section className={`py-20 lg:py-32 ${gutter}`}>
          <h2 className="flare max-w-[14em] text-[clamp(2rem,3.6vw,3.25rem)]">
            Mail that needs you is loud. The rest is quiet.
          </h2>
          <ul className="mt-12 border-t">
            {lanes.map((lane) => (
              <li
                key={lane.name}
                className="grid items-baseline gap-x-10 gap-y-2 border-b py-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.8fr)]"
              >
                <h3 className={`flare leading-none ${lane.size}`}>{lane.name}</h3>
                <p className="max-w-[26rem] text-lg text-pretty">{lane.text}</p>
                <p className="text-lg text-soft">{lane.example}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="grid border-t lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
          <div className={`py-16 lg:py-28 ${gutter} lg:pr-[4vw]`}>
            <h2 className="flare text-[clamp(2rem,3.6vw,3.25rem)]">Done before you open it</h2>
            <p className="mt-5 max-w-[30rem] text-xl leading-normal text-pretty text-soft">
              Autopilot reads mail as it arrives. Tell it what to do in plain words, like "mark
              build notices done unless one failed", and see what a rule matches before you save it.
            </p>
          </div>
          <figure className="field px-5 py-14 sm:px-8 lg:px-[3.5vw] lg:py-28">
            <ol className="max-w-[44rem]">
              {log.map(([time, text]) => (
                <li
                  key={text}
                  className="grid grid-cols-[4rem_minmax(0,1fr)] border-t py-4 text-lg first:border-t-0"
                >
                  <time className="text-soft">{time}</time>
                  <span className="text-pretty">{text}</span>
                </li>
              ))}
            </ol>
            <figcaption className="mt-5 text-soft">
              An example morning. Everything it files is in a list like this, with an undo.
            </figcaption>
          </figure>
        </section>

        <section className={`bg-go py-20 text-on-go lg:py-32 ${gutter}`}>
          <h2 className="flare text-[clamp(3rem,8vw,7.5rem)] leading-[0.95] tracking-[-0.03em]">
            AI writes. You send.
          </h2>
          <div className="mt-12 grid gap-x-16 gap-y-10 text-lg lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="max-w-[34rem]">
              <h3 className="text-2xl font-semibold">What it does alone</h3>
              <p className="mt-3 leading-relaxed text-pretty">
                It reads new mail, sorts it, sums it up and writes answers for you to pick from. It
                files mail under rules you turned on. Each time it does, that is logged and you can
                undo it.
              </p>
            </div>
            <div className="max-w-[34rem]">
              <h3 className="text-2xl font-semibold">What it leaves to you</h3>
              <p className="mt-3 leading-relaxed text-pretty">
                Sending and deleting, unless you say otherwise. Give it a whole piece of work and it
                comes back with exactly who and what, and waits for your yes. Every message waits
                ten seconds before it leaves, so you can still take it back.
              </p>
            </div>
          </div>
        </section>

        <section className={`py-20 lg:py-32 ${gutter}`}>
          <h2 className="flare max-w-[14em] text-[clamp(2rem,3.6vw,3.25rem)]">
            Run it on your own computer, or let us
          </h2>
          <div className="mt-10 grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div>
              <h3 className="text-2xl font-semibold">Host it yourself</h3>
              <p className="mt-2 max-w-[36rem] text-lg leading-relaxed text-pretty text-soft">
                Free and open source, with every feature. Connect an AI model that runs on your own
                machine and your mail never goes to an AI company.
              </p>
              <pre className="field mt-5 max-w-[40rem] overflow-x-auto rounded-lg px-5 py-4 font-mono text-sm leading-relaxed">
                {`git clone ${REPO}.git\ncd email-saas\npnpm install\npnpm dev`}
              </pre>
              <a className="link mt-4 inline-block text-lg" href={`${REPO}#run-it-yourself`}>
                Read the setup guide
              </a>
            </div>
            <div>
              <h3 className="text-2xl font-semibold">Let us host it</h3>
              <p className="mt-2 max-w-[28rem] text-lg leading-relaxed text-pretty text-soft">
                The same app for a small monthly fee, with updates and backups handled. It isn't
                open yet.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer
        className={`flex flex-wrap items-center justify-between gap-4 border-t py-8 text-soft ${gutter}`}
      >
        <Logo />
        <span className="flex flex-wrap gap-x-6 gap-y-2">
          <span>In early development</span>
          <a className="link text-ink" href={REPO}>
            Source code
          </a>
        </span>
      </footer>
    </div>
  );
}
