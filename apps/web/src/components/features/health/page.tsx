import { ArrowLeft, Check, Copy, Question, WarningCircle } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { format, parseISO } from "date-fns";
import { useState } from "react";
import { toast } from "sonner";
import { peopleNames, planTime, plural, recently, shortTime } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { Act, Acts } from "../../mail/answer";
import { Side, useDesk } from "../../mail/desk";
import { Tag } from "../../mail/mailbox";
import { ListSkeleton } from "../../mail/thread-list";
import { type Check as DomainCheck, type Health, useRefreshHealth } from "./use-health";

/** Its own page. `part` is "never" for the list of people that automatic mail never goes to. */
export function HealthPage({ part }: { part: string | null }) {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const { data, isPending, isError, refetch } = useQuery(
    trpc.health.overview.queryOptions(scope, { refetchInterval: 30_000 }),
  );
  if (part === "never") return <NeverList />;
  if (isPending) return <ListSkeleton />;
  if (isError)
    return (
      <div className="grid justify-items-start gap-4 p-7">
        <h1 className="flare text-2xl">Sender health did not load</h1>
        <button type="button" className="btn btn-go" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  return (
    <div className="h-full overflow-y-auto">
      <div className="column pt-6 pb-24">
        <h1 className="flare text-3xl max-wide:sr-only">Sender health</h1>
        <p className="mt-2 max-w-[62ch] text-lg text-pretty text-soft">
          Whether your mail arrives, and how much automatic mail may leave.
        </p>
        <div className="mt-2 -ml-3 flex flex-wrap wide:hidden">
          <button type="button" className="btn btn-text" onClick={() => go("health", "never")}>
            Never write to
          </button>
          <button type="button" className="btn btn-text" onClick={() => go("settings", "health")}>
            Settings
          </button>
        </div>
        {data.map((box) => (
          <Mailbox key={box.mailboxId} health={box} />
        ))}
      </div>
      <Side>
        <div className="flex min-h-0 flex-1 flex-col max-wide:hidden">
          <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-6">
            <h2 className="text-xl font-semibold">Today</h2>
            <ul className="mt-2 grid gap-5">
              {data.map((box) => (
                <Today key={box.mailboxId} health={box} />
              ))}
            </ul>
          </div>
          <Acts>
            <Act name="Never write to" onClick={() => go("health", "never")} />
            <Act name="Settings" onClick={() => go("settings", "health")} />
          </Acts>
        </div>
      </Side>
    </div>
  );
}

/** What matters right now, on your side. */
function Today({ health }: { health: Health }) {
  const { boxOf } = useDesk();
  const { pause, fix, days, held } = health;
  const [today] = days ?? [];
  return (
    <li>
      <p className="font-semibold">{boxOf(health.mailboxId).address}</p>
      {pause?.state === "paused" && <p>Automatic mail waits until you go on.</p>}
      {today && !pause && (
        <p>
          {today.used} of {today.limit} automatic emails used
        </p>
      )}
      {held.length > 0 && !pause && <p>{plural(held.length, "email")} moved to later</p>}
      {fix && <p>To fix: {titles[fix.name][1]}</p>}
      {!fix && !pause && <p className="text-soft">Nothing for you to do</p>}
    </li>
  );
}

const headline = ({ state, pause, fix, handledBy }: Health) =>
  state === "paused"
    ? "Automatic mail is paused"
    : fix
      ? "Something needs fixing"
      : pause
        ? "Many emails did not arrive"
        : state === "unknown"
          ? "Not looked at yet"
          : handledBy
            ? "In good hands"
            : "Everything is in order";

function Mailbox({ health }: { health: Health }) {
  const trpc = useTRPC();
  const { boxOf, tagged } = useDesk();
  const box = boxOf(health.mailboxId);
  const refresh = useRefreshHealth();
  const again = useMutation(
    trpc.health.recheck.mutationOptions({
      onSuccess: () => toast(`Looked at ${health.domain} again`),
      onError: (error) => toast(error.message),
      onSettled: refresh,
    }),
  );
  const goOn = useMutation(
    trpc.health.goOn.mutationOptions({
      onSuccess: () => toast("Automatic mail goes on"),
      onError: (error) => toast(error.message),
      onSettled: refresh,
    }),
  );
  const { pause, numbers, days, held, checks, handledBy } = health;
  return (
    <section aria-label={box.address} className="mt-10 border-t pt-6">
      <p className="text-soft">
        {tagged && <Tag box={box} className="mr-2" />}
        {box.address}
      </p>
      <h2 className="flare mt-1 text-2xl">{headline(health)}</h2>
      {pause && (
        <div className="mt-3">
          <p className="max-w-[62ch] text-lg text-pretty">
            {pause.failed} of the last {pause.outOf} emails could not be delivered.{" "}
            {pause.state === "paused"
              ? "What the agent and follow-ups wanted to send waits. Look at the list of addresses before you go on, because more failures hurt all your mail."
              : "Look at where the addresses come from before you send more."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-go"
              disabled={goOn.isPending}
              onClick={() => goOn.mutate({ mailboxId: health.mailboxId })}
            >
              {pause.state === "paused" ? "Go on sending" : "I have looked at it"}
            </button>
            <button type="button" className="btn btn-line" onClick={() => go("sent")}>
              Look at sent mail
            </button>
          </div>
        </div>
      )}

      {handledBy ? (
        <p className="mt-3 max-w-[62ch] text-lg text-pretty text-soft">
          {handledBy} looks after everything for {health.domain} addresses, so there is nothing to
          set up. How much you send, and to whom, is what counts.
        </p>
      ) : (
        <Checks checks={checks} first={health.fix?.name ?? null} />
      )}
      {!handledBy && box.provider !== "sample" && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 text-soft">
          {health.checkedAt
            ? `Checked ${recently(health.checkedAt)}.`
            : "The first look comes within a minute."}
          <button
            type="button"
            className="link pointer-coarse:min-h-11"
            disabled={again.isPending}
            onClick={() => again.mutate({ mailboxId: health.mailboxId })}
          >
            {again.isPending ? "Looking" : "Look again now"}
          </button>
        </p>
      )}

      {days && <Days days={days} />}
      {held.length > 0 && <Held held={held} />}

      <h3 className="mt-8 text-lg font-semibold">Last 30 days</h3>
      {numbers.sent ? (
        <Numbers numbers={numbers} />
      ) : (
        <p className="mt-1 text-soft">Nothing was sent from here.</p>
      )}
    </section>
  );
}

const titles: Record<DomainCheck["name"], [title: string, term: string]> = {
  spf: ["Who may send for you", "SPF"],
  dkim: ["Your mail is signed", "DKIM"],
  dmarc: ["What happens to fake mail", "DMARC"],
  mx: ["Answers can reach you", "MX"],
  blocklists: ["Lists of spam senders", "spam lists"],
};
const marks = {
  good: [Check, "Fine"],
  improve: [Check, "Could be better"],
  bad: [WarningCircle, "Needs fixing"],
  unknown: [Question, "Unknown"],
} as const;

function Checks({ checks, first }: { checks: DomainCheck[]; first: string | null }) {
  // What is wrong comes first, and of that the most important one.
  const rank = (c: DomainCheck) =>
    c.name === first ? 0 : c.state === "bad" ? 1 : c.state === "unknown" ? 2 : 3;
  return (
    <ul className="mt-4">
      {[...checks]
        .sort((a, b) => rank(a) - rank(b))
        .map((check) => {
          const [Mark, said] = marks[check.state];
          const bad = check.state === "bad";
          const [title, term] = titles[check.name];
          return (
            <li key={check.name} className="flex gap-3 border-t py-3.5">
              <Mark
                size={18}
                weight="bold"
                className={clsx("mt-0.5 shrink-0", bad ? "text-ember" : "text-soft")}
                aria-label={said}
              />
              <div className="min-w-0 flex-1">
                <p>
                  <span className="font-semibold">{title}</span>{" "}
                  <span className="text-sm text-soft">{term}</span>
                  {check.name === first && checks.filter((c) => c.state === "bad").length > 1 && (
                    <span className="ml-2 font-semibold text-ember">Fix this first</span>
                  )}
                </p>
                <p className="max-w-[62ch] text-pretty text-soft">{check.text}</p>
                {check.state !== "good" && check.todo && (
                  <p className="mt-1.5 max-w-[62ch] text-pretty">{check.todo}</p>
                )}
                {check.record &&
                  (bad ? (
                    <DnsRecord record={check.record} />
                  ) : (
                    <details className="mt-1">
                      <summary className="pointer-coarse:py-2">Make it stricter</summary>
                      <DnsRecord record={check.record} />
                    </details>
                  ))}
              </div>
            </li>
          );
        })}
    </ul>
  );
}

function DnsRecord({ record }: { record: NonNullable<DomainCheck["record"]> }) {
  return (
    <div className="mt-2.5 rounded-lg bg-hover px-3.5 py-3">
      <p className="text-sm text-soft">
        Add or change this record where your domain is managed, such as Cloudflare or GoDaddy.
      </p>
      <dl className="mt-2 grid gap-2">
        <div>
          <dt className="text-sm text-soft">Type</dt>
          <dd className="font-semibold">{record.type}</dd>
        </div>
        <Copyable name="Name" value={record.name} />
        <Copyable name="Content" value={record.value} />
      </dl>
    </div>
  );
}

function Copyable({ name, value }: { name: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast("The browser did not allow copying. Select the text instead.");
    }
  };
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <dt className="text-sm text-soft">{name}</dt>
        <dd className="font-medium break-all select-all">{value}</dd>
      </div>
      <button
        type="button"
        className="btn btn-line shrink-0"
        aria-label={`Copy the ${name.toLowerCase()}`}
        onClick={copy}
      >
        <Copy size={14} aria-hidden="true" /> {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Today and the days after it: what is planned, out of what may leave. */
function Days({ days }: { days: NonNullable<Health["days"]> }) {
  const most = Math.max(...days.map((d) => d.limit), 1);
  const [today] = days;
  return (
    <div className="mt-8">
      <h3 className="text-lg font-semibold">Automatic mail</h3>
      {today && (
        <p className="mt-1 text-soft">
          Today {today.used} of {today.limit}.{" "}
          {today.used >= today.limit
            ? "More would move to the next day."
            : `${today.limit - today.used} more may leave.`}
        </p>
      )}
      <ol
        className="mt-3 grid grid-cols-7 gap-1.5 wide:max-w-[34rem] wide:gap-2.5"
        aria-label="The next days"
      >
        {days.map((day, i) => {
          const date = parseISO(day.day);
          return (
            <li key={day.day} className="text-center">
              <span
                className="flex h-20 items-end overflow-hidden rounded-md bg-hover"
                title={`${format(date, "EEEE d MMMM")}: ${day.used} planned, up to ${day.limit}`}
              >
                {/* The tinted part is what may leave. The solid part in it is taken. */}
                <span
                  className="relative w-full bg-field"
                  style={{ height: `${Math.max(8, (day.limit / most) * 100)}%` }}
                >
                  <span
                    className="absolute inset-x-0 bottom-0 bg-go"
                    style={{ height: `${Math.min(100, (day.used / day.limit) * 100)}%` }}
                  />
                </span>
              </span>
              <span className="mt-1.5 block text-sm font-semibold">
                {day.used}
                <span className="font-normal text-soft">/{day.limit}</span>
              </span>
              <span className="block text-sm text-soft">
                {i === 0 ? "Today" : format(date, "EEE")}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const reasons = {
  day: "enough for that day",
  domain: "enough for that company on that day",
  gap: "a short break in between",
  paused: "waits until you go on",
};
function Held({ held }: { held: Health["held"] }) {
  const [all, setAll] = useState(false);
  const shown = all ? held : held.slice(0, 5);
  return (
    <div className="mt-8">
      <h3 className="text-lg font-semibold">{plural(held.length, "email")} moved to later</h3>
      <ul className="mt-1.5">
        {shown.map((mail) => (
          <li key={mail.id} className="flex items-baseline gap-4 border-t py-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{peopleNames(mail.to)}</span>
              <span className="block truncate text-soft">{mail.subject}</span>
            </span>
            <span className="shrink-0 text-right text-sm">
              <span className="block font-medium">
                {mail.why !== "paused" && mail.sendAt && planTime(mail.sendAt)}
              </span>
              <span className="block text-soft">{reasons[mail.why]}</span>
            </span>
          </li>
        ))}
      </ul>
      {held.length > shown.length && (
        <button
          type="button"
          className="link mt-2 pointer-coarse:min-h-11"
          onClick={() => setAll(true)}
        >
          Show all {held.length}
        </button>
      )}
    </div>
  );
}

function Numbers({ numbers }: { numbers: Health["numbers"] }) {
  const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "");
  const rows: [string, number, string][] = [
    ["Sent", numbers.sent, ""],
    ["Arrived", numbers.arrived, share(numbers.arrived, numbers.sent)],
    ["Not delivered", numbers.failed, share(numbers.failed, numbers.sent)],
    [
      "Opened",
      numbers.opened,
      numbers.tracked
        ? `${share(numbers.opened, numbers.tracked)} of tracked mail`
        : "nothing was tracked",
    ],
    ["Answered", numbers.answered, share(numbers.answered, numbers.sent)],
  ];
  return (
    <dl className="mt-1.5 wide:max-w-[34rem]">
      {rows.map(([name, count, part]) => (
        <div
          key={name}
          className="grid grid-cols-[1fr_4rem_9rem] items-baseline gap-3 border-t py-2"
        >
          <dt>{name}</dt>
          <dd className="text-right text-lg font-semibold tabular-nums">{count}</dd>
          <dd className="text-sm text-soft">{part}</dd>
        </div>
      ))}
    </dl>
  );
}

const whys = {
  failed: "Could not be delivered",
  opted_out: "Asked not to",
  person: "You added it",
};

function NeverList() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data } = useQuery(trpc.health.never.queryOptions());
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.health.never.queryKey() });
  const add = useMutation(
    trpc.health.addNever.mutationOptions({
      onSuccess: ({ added }) => {
        setText("");
        toast(added ? `Added ${added}` : "Already on the list");
      },
      onSettled: refresh,
    }),
  );
  const allow = useMutation(
    trpc.health.allowAgain.mutationOptions({
      onSuccess: ({ address }) => {
        toast(`Automatic mail may go to ${address} again`, {
          action: { label: "Undo", onClick: () => add.mutate({ text: address }) },
        });
      },
      onError: (error) => toast(error.message),
      onSettled: refresh,
    }),
  );
  if (!data) return <ListSkeleton />;
  const shown = data.filter((n) => n.address.includes(search.trim().toLowerCase()));
  return (
    <div className="h-full overflow-y-auto">
      <div className="column pt-4 pb-24">
        <button type="button" className="btn btn-text -ml-2.5 px-2.5" onClick={() => go("health")}>
          <ArrowLeft size={16} aria-hidden="true" /> Sender health
        </button>
        <h1 className="flare mt-3 text-3xl">Never write to</h1>
        <p className="mt-2 max-w-[62ch] text-lg text-pretty text-soft">
          Nothing the agent or a follow-up sends goes to these people. You can still write to them
          yourself.
        </p>
        <form
          className="mt-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) add.mutate({ text });
          }}
        >
          <label className="font-semibold">
            Add addresses or whole domains
            <textarea
              rows={1}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="maya@example.com, example.org"
              className="input mt-1.5 field-sizing-content min-h-11 resize-none font-normal"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {add.isError && (
            <p role="alert" className="mt-2 font-medium text-ember">
              {add.error.message}
            </p>
          )}
          <button
            type="submit"
            className="btn btn-go mt-2"
            disabled={!text.trim() || add.isPending}
          >
            Add
          </button>
        </form>
        {data.length > 10 && (
          <input
            type="search"
            aria-label="Search the list"
            placeholder="Search the list"
            className="input mt-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}
        <ul className="mt-6">
          {shown.slice(0, 200).map((n) => (
            <li key={n.id} className="flex items-center gap-3 border-t py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {n.address.startsWith("@") ? `Everyone at ${n.address.slice(1)}` : n.address}
                </span>
                <span className="block text-sm text-pretty text-soft">
                  {whys[n.why]}, {shortTime(n.createdAt)}
                  {n.note && `. ${n.note}`}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-text shrink-0"
                aria-label={`Allow ${n.address} again`}
                disabled={allow.isPending}
                onClick={() => allow.mutate({ address: n.address })}
              >
                Allow again
              </button>
            </li>
          ))}
        </ul>
        {!shown.length && (
          <p className="text-soft">
            {data.length ? "Nobody by that name." : "Nobody is on the list."}
          </p>
        )}
        {shown.length > 200 && (
          <p className="mt-3 text-soft">Search to see the other {shown.length - 200}.</p>
        )}
      </div>
    </div>
  );
}
