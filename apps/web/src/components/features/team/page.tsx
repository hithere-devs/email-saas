import { CaretRight } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cleanPlain } from "@/lib/clean-html";
import {
  coming,
  fileSize,
  lead,
  peopleNames,
  personName,
  plural,
  recently,
  shortTime,
} from "@/lib/format";
import { go } from "@/lib/routes";
import { may, useRefreshTeam } from "@/lib/team";
import { type HeldMail, type TeamNumbers, type TeamRow, useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { useKeys } from "@/lib/use-keys";
import { type Patch, useThreadActions } from "@/lib/use-thread-actions";
import { Act, Acts, Answer } from "../../mail/answer";
import { Options } from "../../mail/controls";
import { Side, useDesk } from "../../mail/desk";
import { Dot, MailboxTag } from "../../mail/mailbox";
import { recipients } from "../../mail/recipients";
import { ListSkeleton } from "../../mail/thread-list";
import { ThreadView } from "../../mail/thread-view";
import { Initials } from ".";

const tabs = [
  { id: "mine", name: "Mine", empty: "You have nothing open here" },
  { id: "nobody", name: "Nobody's", empty: "Someone has everything that needs an answer" },
  { id: "all", name: "Everyone's", empty: "Nothing here" },
  { id: "late", name: "Waiting too long", empty: "Nothing has waited too long" },
  { id: "mentions", name: "Notes to you", empty: "No new notes name you" },
  { id: "approvals", name: "Needs a yes", empty: "No answers wait for your yes" },
] as const;
type Tab = (typeof tabs)[number]["id"];
const states = [
  ["open", "Open"],
  ["waiting", "Waiting"],
  ["closed", "Closed"],
] as const;

/** Kept while someone opens a conversation and comes back. */
let last: { tab: Tab | null; person: string | null; state: "open" | "waiting" | "closed" } = {
  tab: null,
  person: null,
  state: "open",
};

/** Mail of the shared mailboxes, by who has it. */
export function TeamPage({ part }: { part: string | null }) {
  const trpc = useTRPC();
  const { boxes, only, view } = useDesk();
  const first = useFeature("team").feature?.settings.firstTab ?? "mine";
  const [{ tab: chosen, person, state }, setKept] = useState(last);
  const keep = (patch: Partial<typeof last>) => {
    last = { ...last, ...patch };
    setKept(last);
  };
  // The switcher at the top left narrows this page as well.
  const mailboxId = only?.shared ? only.id : undefined;
  const { data: numbers } = useQuery(
    trpc.team.numbers.queryOptions({ mailboxId }, { refetchInterval: 20_000 }),
  );
  const asked = part === "approvals" ? "approvals" : (chosen ?? first);
  const tab = asked;
  const listed = tab !== "approvals";
  const list = useInfiniteQuery(
    trpc.team.list.infiniteQueryOptions(
      {
        tab: listed ? tab : "mine",
        state,
        mailboxId,
        ...(person && tab === "all" && { person }),
      },
      {
        getNextPageParam: (page) => page.nextCursor,
        enabled: listed,
        refetchInterval: 20_000,
      },
    ),
  );
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.threads) ?? [], [list.data]);
  const [cursor, setCursor] = useState(0);
  const at = Math.max(0, Math.min(cursor, rows.length - 1));
  const current = rows[at];
  const pick = (id: Tab) => {
    keep({ tab: id, ...(id !== "all" && { person: null }) });
    setCursor(0);
    if (part) go("team", null, { replace: true });
  };
  const reading = part && part !== "approvals" ? part : null;
  const step = (by: 1 | -1) => setCursor(Math.max(0, Math.min(rows.length - 1, at + by)));
  useKeys(
    view.kind === "context" && !reading && listed
      ? {
          j: () => step(1),
          ArrowDown: () => step(1),
          k: () => step(-1),
          ArrowUp: () => step(-1),
          Enter: current && (() => go("team", current.id)),
          o: current && (() => go("team", current.id)),
        }
      : {},
    1,
  );

  if (!boxes.some((box) => box.shared)) return <NothingShared />;
  if (reading) return <Open id={reading} rows={rows} />;
  return (
    <div className="h-full overflow-y-auto">
      <div className="pt-5 pb-10 pl-2 wide:pl-4">
        <header className="px-3 wide:pl-8">
          <h1 className="sr-only">Shared mailboxes</h1>
          <fieldset className="flex flex-wrap gap-1.5">
            <legend className="sr-only">Show</legend>
            {tabs.map(({ id, name }) => {
              const count = id === "all" ? 0 : (numbers?.tabs[id] ?? 0);
              // Only shown where someone has to say yes at all, or one is waiting.
              if (id === "approvals" && !count && tab !== id) return null;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={tab === id}
                  className={clsx("btn wide:h-8! px-3!", tab === id ? "btn-go" : "btn-line")}
                  onClick={() => pick(id)}
                >
                  {name}
                  {count > 0 && <span className="font-normal">{count}</span>}
                </button>
              );
            })}
          </fieldset>
          {(tab === "mine" || tab === "all") && (
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <Options
                label="State"
                options={states}
                value={state}
                onChange={(next) => {
                  keep({ state: next });
                  setCursor(0);
                }}
              />
              {person && (
                <button type="button" className="link" onClick={() => keep({ person: null })}>
                  Only {numbers?.people.find((p) => p.id === person)?.name}. Show everyone
                </button>
              )}
            </div>
          )}
        </header>
        {!listed ? (
          <Approvals />
        ) : list.isPending ? (
          <ListSkeleton />
        ) : list.isError ? (
          <div className="grid justify-items-start gap-4 px-3 pt-7 wide:pl-8">
            <h2 className="flare text-2xl">This list did not load</h2>
            <button type="button" className="btn btn-go" onClick={() => list.refetch()}>
              Try again
            </button>
          </div>
        ) : rows.length ? (
          <ul className="mt-3">
            {rows.map((row, i) => (
              <Row
                key={row.id}
                row={row}
                people={numbers?.people ?? []}
                current={i === at}
                onOpen={() => {
                  setCursor(i);
                  go("team", row.id);
                }}
              />
            ))}
          </ul>
        ) : (
          <p className="flare px-3 pt-10 text-2xl wide:pl-8">
            {tabs.find((t) => t.id === tab)?.empty}
          </p>
        )}
        {list.hasNextPage && listed && (
          <More busy={list.isFetchingNextPage} onMore={() => list.fetchNextPage()} />
        )}
        {numbers && (
          <People
            numbers={numbers}
            chosen={person}
            onPick={(id) => {
              keep({ tab: "all", person: id });
              setCursor(0);
              if (part) go("team", null, { replace: true });
            }}
          />
        )}
      </div>
      {listed && current && (
        <Side>
          <Peek key={current.id} row={current} />
        </Side>
      )}
    </div>
  );
}

function NothingShared() {
  return (
    <div className="column grid justify-items-start gap-4 pt-10">
      <h1 className="flare text-3xl">No mailbox is shared yet</h1>
      <p className="max-w-[60ch] text-lg text-pretty text-soft">
        Choose one to share and invite the people who work in it. Nobody sees anything before that.
      </p>
      <button type="button" className="btn btn-go" onClick={() => go("settings", "team")}>
        Share a mailbox
      </button>
    </div>
  );
}

function More({ busy, onMore }: { busy: boolean; onMore: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && !busy && onMore(),
      { rootMargin: "600px" },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [busy, onMore]);
  return (
    <div ref={end} className="p-6 text-soft">
      Loading older mail
    </div>
  );
}

function Row({
  row,
  people,
  current,
  onOpen,
}: {
  row: TeamRow;
  people: TeamNumbers["people"];
  current: boolean;
  onOpen: () => void;
}) {
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) item.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const holder = people.find((p) => p.id === row.holder);
  return (
    <li
      ref={item}
      className={clsx(
        "scroll-my-2 rounded-l-lg",
        current
          ? "wide:field max-wide:mr-2 max-wide:rounded-lg max-wide:hover:bg-hover"
          : "mr-2 rounded-lg hover:bg-hover",
      )}
    >
      <button
        type="button"
        aria-current={current || undefined}
        className={clsx(
          "grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 rounded-md py-3 pr-4 pl-3 text-left -outline-offset-2 wide:pl-8",
          current ? "wide:pr-8" : "wide:pr-6",
        )}
        onClick={onOpen}
      >
        <span className="truncate text-lg font-semibold">
          {row.state === "open" ? lead(row) : row.subject}
        </span>
        <span
          className={clsx(
            "justify-self-end text-sm",
            row.late ? "font-semibold text-ember" : "text-soft",
          )}
          title={row.late ? "This has waited too long" : undefined}
        >
          {row.late && <span className="max-wide:sr-only">Waiting since </span>}
          {shortTime(row.lastMessageAt)}
        </span>
        <span className="flex min-w-0 items-baseline gap-2 text-soft">
          <MailboxTag id={row.mailboxId} className="shrink-0" />
          <span className={clsx("shrink-0", row.unread && "font-semibold text-ink")}>
            {peopleNames(row.people)}
          </span>
          <span className="min-w-0 truncate">{row.subject}</span>
        </span>
        <span className="flex items-center gap-1.5 justify-self-end text-sm text-soft">
          {holder ? (
            <>
              <Initials name={holder.name} me={holder.me} />
              <span className="max-w-32 truncate max-wide:sr-only">
                {holder.me ? "You" : holder.name}
              </span>
            </>
          ) : (
            "Nobody"
          )}
        </span>
      </button>
    </li>
  );
}

const speed = (minutes: number | null) =>
  minutes === null
    ? null
    : minutes < 60
      ? plural(Math.max(1, Math.round(minutes)), "minute")
      : minutes < 60 * 48
        ? plural(Math.round(minutes / 60), "hour")
        : plural(Math.round(minutes / 1440), "day");

/** What everyone has. Choosing a person shows their mail. */
function People({
  numbers,
  chosen,
  onPick,
}: {
  numbers: TeamNumbers;
  chosen: string | null;
  onPick: (id: string | null) => void;
}) {
  if (numbers.people.length < 2) return null;
  return (
    <section className="mt-10 px-3 wide:pl-8" aria-labelledby="team-people">
      <h2 id="team-people" className="flare text-2xl">
        People
      </h2>
      <ul className="mt-3 max-w-[46rem] border-t">
        {numbers.people.map((p) => (
          <li key={p.id} className="border-b">
            <button
              type="button"
              aria-pressed={chosen === p.id}
              className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-2.5 text-left hover:bg-hover aria-pressed:bg-hover"
              onClick={() => onPick(chosen === p.id ? null : p.id)}
            >
              <Initials name={p.name} me={p.me} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">
                  {p.me ? `${p.name} (you)` : p.name}
                </span>
                <span className="block text-sm text-soft">
                  {[
                    p.awayUntil && `Away until ${coming(p.awayUntil).replace(/^on /, "")}`,
                    p.answered > 0 &&
                      `${p.answered} answered in 30 days, usually within ${speed(p.minutes)}`,
                  ]
                    .filter(Boolean)
                    .join(". ") || "No answers in the last 30 days"}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="font-semibold">{p.open} open</span>
                {p.late > 0 && (
                  <span className="block text-sm font-semibold text-ember">{p.late} late</span>
                )}
              </span>
              <CaretRight size={14} className="shrink-0 text-soft" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Your side of the row the cursor is on: take it, or answer it without opening it. */
function Peek({ row }: { row: TeamRow }) {
  const trpc = useTRPC();
  const refresh = useRefreshTeam();
  const { boxOf } = useDesk();
  const names = useQuery(trpc.team.names.queryOptions(undefined, { staleTime: 60_000 })).data;
  const me = names?.find((p) => p.me)?.id;
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 90);
    return () => clearTimeout(timer);
  }, []);
  const { data } = useQuery(trpc.thread.queryOptions({ id: row.id }, { enabled: settled }));
  const assign = useMutation(
    trpc.team.assign.mutationOptions({
      onError: (error) => toast(error.message),
      onSettled: refresh,
    }),
  );
  const box = boxOf(row.mailboxId);
  const mine = Boolean(me) && row.holder === me;
  const mayAnswer = may(box, "answer");
  const { to, cc } = recipients(data?.messages.at(-1), box.address);
  const give = () => assign.mutate({ threadIds: [row.id], to: mine ? null : (me ?? null) });
  useKeys({ i: mayAnswer && Boolean(me) && give }, 1);
  return (
    <div className="flex min-h-0 flex-col max-wide:hidden wide:flex-1">
      {row.summary && <p className="px-10 pt-5 text-pretty">{row.summary}</p>}
      {row.state === "open" ? (
        <Answer
          thread={row}
          choices={data?.choices ?? []}
          to={to}
          cc={cc}
          unfinished={data?.draft}
          loading={!data}
          onAnswered={() => {}}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-5">
          {!row.summary && <p className="text-pretty">{row.snippet}</p>}
        </div>
      )}
      <Acts>
        {mayAnswer && me && (
          <Act
            name={mine ? "Let go of it" : "Take it"}
            keys="I"
            disabled={assign.isPending}
            onClick={give}
          />
        )}
        <Act name="Open" keys="O" onClick={() => go("team", row.id)} />
      </Acts>
    </div>
  );
}

function Open({ id, rows }: { id: string; rows: TeamRow[] }) {
  const { view } = useDesk();
  const act = useThreadActions();
  const refresh = useRefreshTeam();
  const [snoozing, setSnoozing] = useState(false);
  const index = rows.findIndex((row) => row.id === id);
  const back = () => go("team");
  const step = (by: 1 | -1) => {
    const next = rows[index + by];
    if (index >= 0 && next) go("team", next.id, { replace: true });
  };
  const finish = (patch: Patch, message: string) => {
    back();
    act([id], patch, message);
    // The numbers on the page are asked for again once it is saved.
    setTimeout(refresh, 400);
  };
  useKeys(
    {
      j: () => step(1),
      ArrowDown: () => step(1),
      k: () => step(-1),
      ArrowUp: () => step(-1),
      Escape: back,
      e: () => finish({ status: "done" }, "Marked done"),
      u: () => finish({ unread: true }, "Marked unread"),
      h: view.kind === "context" && (() => setSnoozing(true)),
      "#": () => finish({ status: "trash" }, "Moved to trash"),
    },
    1,
  );
  return (
    <ThreadView
      key={id}
      id={id}
      position={index >= 0 ? { index, total: rows.length } : null}
      numbers
      snoozing={snoozing}
      onSnoozing={setSnoozing}
      onBack={back}
      onStep={step}
      onAct={(patch, message) => act([id], patch, message)}
      onFinish={finish}
      onAnswered={() => {
        back();
        setTimeout(refresh, 400);
      }}
    />
  );
}

/** Answers of others that leave only after a yes. */
function Approvals() {
  const trpc = useTRPC();
  const { data, isPending } = useQuery(
    trpc.team.approvals.queryOptions(undefined, { refetchInterval: 20_000 }),
  );
  if (isPending) return <ListSkeleton />;
  if (!data?.length)
    return <p className="flare px-3 pt-10 text-2xl wide:pl-8">No answers wait for your yes</p>;
  return (
    <ul className="grid max-w-[46rem] gap-8 px-3 pt-6 wide:pl-8">
      {data.map((mail) => (
        <Approval key={mail.id} mail={mail} />
      ))}
    </ul>
  );
}

function Approval({ mail }: { mail: HeldMail }) {
  const trpc = useTRPC();
  const refresh = useRefreshTeam();
  const { boxOf } = useDesk();
  const [refusing, setRefusing] = useState(false);
  const [note, setNote] = useState("");
  const html = useMemo(() => cleanPlain(mail.html), [mail.html]);
  const decide = useMutation(
    trpc.team.decide.mutationOptions({
      onSuccess: (_data, { yes }) => toast(yes ? "It is on its way" : `Sent back to ${mail.by}`),
      onError: (error) => toast(error.message),
      onSettled: refresh,
    }),
  );
  const people = (list: typeof mail.to) => list.map(personName).join(", ");
  return (
    <li>
      <p className="flex flex-wrap items-center gap-x-2 text-soft">
        <Dot box={boxOf(mail.mailboxId)} />
        <span>
          <span className="font-semibold text-ink">{mail.by}</span> wrote this{" "}
          {recently(mail.askedAt)}
          {mail.sendAt && `, to leave ${coming(mail.sendAt)}`}.
        </span>
      </p>
      <article className="sheet mt-2 rounded-lg border px-4 py-3.5">
        <p className="text-soft">
          To <span className="font-semibold text-ink">{people(mail.to)}</span>
          {mail.cc.length > 0 && `, copy to ${people(mail.cc)}`}
          {mail.bcc.length > 0 && `, hidden copy to ${people(mail.bcc)}`}
        </p>
        <h2 className="mt-1 text-lg font-semibold">{mail.subject || "No subject"}</h2>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: cleanPlain keeps bare structure only */}
        <div className="letter mt-3" dangerouslySetInnerHTML={{ __html: html }} />
        {mail.files.length > 0 && (
          <ul className="mt-4 grid gap-1">
            {mail.files.map((file) => (
              <li key={file.id} className="flex gap-2">
                <a className="link min-w-0 truncate" href={`/api/files/${file.id}`} download>
                  {file.name}
                </a>
                <span className="shrink-0 text-soft">{fileSize(file.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </article>
      {refusing && (
        <textarea
          // biome-ignore lint/a11y/noAutofocus: it opens because someone asked for it
          autoFocus
          aria-label="What should change"
          placeholder="What should change? You can leave this empty."
          className="input mt-3 field-sizing-content min-h-20 resize-none"
          maxLength={1000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      )}
      <div className="mt-3 flex flex-wrap gap-1">
        {!refusing && (
          <button
            type="button"
            className="btn btn-go px-4"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ id: mail.id, yes: true })}
          >
            Yes, send it
          </button>
        )}
        <button
          type="button"
          className={refusing ? "btn btn-go px-4" : "btn btn-line"}
          disabled={decide.isPending}
          onClick={() =>
            refusing
              ? decide.mutate({ id: mail.id, yes: false, note: note.trim() })
              : setRefusing(true)
          }
        >
          {refusing ? `Send it back to ${mail.by}` : "Send it back"}
        </button>
        {refusing && (
          <button type="button" className="btn btn-text" onClick={() => setRefusing(false)}>
            Not now
          </button>
        )}
        {mail.threadId && !refusing && (
          <button type="button" className="btn btn-text" onClick={() => go("team", mail.threadId)}>
            Open the conversation
          </button>
        )}
      </div>
    </li>
  );
}
