import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { OpenSample } from "@/components/open-sample";
import { Logo } from "@/components/postmark";
import { useTRPC } from "@/lib/trpc";
import { usePageTitle } from "@/lib/use-page-title";

const REPO = "https://github.com/hithere-devs/email-saas";

const examples = [
  {
    from: "Maya Chen",
    subject: "Q1 launch plan",
    ask: "Approve the $10,500 budget",
    due: "Tomorrow 5pm",
  },
  {
    from: "Priya Nair",
    subject: "Portfolio redesign: first concepts",
    ask: "Pick a time to talk on Thursday",
  },
  {
    from: "Jonas Weber",
    subject: "Contract renewal, clause 4",
    ask: "Choose 30 or 60 days' notice",
  },
  {
    from: "Leela Rivera",
    subject: "Sunday lunch",
    ask: "Say if you're coming and what you'll bring",
  },
];

const lanes = [
  [
    "Reply",
    "Someone needs an answer or a decision from you. The request is written out, with its deadline.",
  ],
  [
    "Waiting",
    "You asked, and they haven't answered. Nothing slips because you forgot to chase it.",
  ],
  ["Read", "Worth knowing, nothing to do. Bookings, notes, statements."],
  ["Rest", "Newsletters and offers, out of the way until you feel like it."],
];

export function Home() {
  usePageTitle();
  const trpc = useTRPC();
  // Assume the sample is there, so the main button does not change under the reader's cursor.
  const sample = useQuery(trpc.welcome.queryOptions()).data?.sampleMailbox ?? true;
  return (
    <div className="mx-auto max-w-6xl px-5 pb-16 sm:px-8">
      <header className="flex h-20 items-center justify-between">
        <span className="flex items-center gap-2.5 font-semibold">
          <Logo className="h-6 text-stamp" />
          Hithere Mail
        </span>
        <nav className="flex items-center gap-1">
          <a className="button button-quiet" href={REPO}>
            GitHub
          </a>
          <Link className="button button-quiet" to="/sign-in">
            Sign in
          </Link>
        </nav>
      </header>

      <main>
        <section className="grid gap-12 pt-10 pb-20 lg:grid-cols-2 lg:items-center lg:pt-20 lg:pb-28">
          <div>
            <h1 className="wide text-[clamp(2.5rem,4.6vw,3.6rem)] leading-[1.04] font-extrabold text-balance">
              See what each email wants from you
            </h1>
            <p className="mt-6 max-w-[34rem] text-lg leading-relaxed text-faded">
              Subject lines bury the point. Hithere Mail shows the request, the deadline and a reply
              that's ready to edit. It's open source, and it can run on your own computer.
            </p>
            <div className="mt-8 flex flex-wrap items-start gap-3">
              {sample ? (
                <OpenSample className="button button-ink h-11 px-5">
                  Try the sample inbox
                </OpenSample>
              ) : (
                <Link className="button button-ink h-11 px-5" to="/sign-in">
                  Open your mail
                </Link>
              )}
              <a className="button button-line h-11 px-5" href={REPO}>
                Get the code
              </a>
            </div>
          </div>

          <figure className="rounded-lg bg-sheet p-2 shadow-lift">
            <figcaption className="grid gap-x-6 px-4 pt-3 pb-2 text-sm sm:grid-cols-[1fr_1.35fr]">
              <span className="hidden text-faded sm:block">What they wrote</span>
              <span className="font-semibold">What they want</span>
            </figcaption>
            <ul>
              {examples.map((mail) => (
                <li
                  key={mail.subject}
                  className="grid gap-x-6 gap-y-1 border-t px-4 py-4 sm:grid-cols-[1fr_1.35fr]"
                >
                  <span className="text-sm text-faded">
                    <span className="block">{mail.from}</span>
                    {mail.subject}
                  </span>
                  <span className="font-semibold text-balance">
                    {mail.ask}
                    {mail.due && (
                      <span className="narrow mt-1 block text-sm text-stamp">{mail.due}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </figure>
        </section>

        <section className="border-t py-16 lg:py-20">
          <h2 className="wide max-w-2xl text-3xl font-bold text-balance">
            Four lanes instead of one long list
          </h2>
          <dl className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
            {lanes.map(([name, text]) => (
              <div key={name}>
                <dt className="text-lg font-semibold">{name}</dt>
                <dd className="mt-2 leading-relaxed text-faded">{text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="grid gap-10 border-t py-16 lg:grid-cols-[1fr_1.15fr] lg:py-20">
          <h2 className="wide text-3xl font-bold text-balance">You decide where your mail lives</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg bg-sheet p-6">
              <h3 className="text-lg font-semibold">Host it yourself</h3>
              <p className="mt-2 leading-relaxed text-faded">
                Free, with every feature. Connect a local AI model and your mail never goes to an AI
                company.
              </p>
              <a className="button button-line mt-5" href={`${REPO}#run-it-yourself`}>
                Read the setup guide
              </a>
            </div>
            <div className="rounded-lg border p-6">
              <h3 className="text-lg font-semibold">Let us host it</h3>
              <p className="mt-2 leading-relaxed text-faded">
                The same open source app for a small monthly fee, with updates and backups handled.
                It isn't open yet.
              </p>
            </div>
          </div>
        </section>

        <section className="border-t py-16 lg:py-20">
          <h2 className="wide max-w-2xl text-3xl font-bold text-balance">AI writes. You send.</h2>
          <p className="mt-4 max-w-2xl text-lg leading-relaxed text-faded">
            The AI can sort, summarize and draft. It has no way to send, delete or forward anything.
            Every message waits ten seconds before it leaves, so you can still take it back.
          </p>
        </section>
      </main>

      <footer className="flex flex-wrap justify-between gap-4 border-t pt-8 text-sm text-faded">
        <span>Hithere Mail is in early development.</span>
        <a className="underline underline-offset-4" href={REPO}>
          Source code
        </a>
      </footer>
    </div>
  );
}
