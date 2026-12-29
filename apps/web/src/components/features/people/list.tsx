import { Menu } from "@base-ui/react/menu";
import { CaretDown, Check } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { plural, shortTime, silence } from "@/lib/format";
import { go } from "@/lib/routes";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { useKeys } from "@/lib/use-keys";
import { Act, Acts } from "../../mail/answer";
import { Side, useDesk } from "../../mail/desk";
import { ListSkeleton } from "../../mail/thread-list";
import { Mine } from "./mine";
import { SamePerson } from "./same";
import { type PersonRow, useContactThem, useWide } from "./shared";

const sorts = [
  { id: "recent", name: "Last contact" },
  { id: "most", name: "Most mail" },
  { id: "name", name: "Name" },
  { id: "waiting", name: "Waiting longest" },
] as const;
type Sort = (typeof sorts)[number]["id"];

export function PeopleList({ due }: { due: boolean }) {
  const trpc = useTRPC();
  const { scope, view } = useDesk();
  const { feature } = useFeature("people");
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [ownSort, setSort] = useState<Sort | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [organisation, setOrganisation] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(text.trim());
      setAt(0);
    }, 200);
    return () => clearTimeout(timer);
  }, [text]);
  const sort = ownSort ?? feature?.settings.sort ?? "recent";
  const facets = useQuery(trpc.people.facets.queryOptions(scope, { staleTime: 60_000 })).data;
  const list = useInfiniteQuery(
    trpc.people.list.infiniteQueryOptions(
      {
        ...scope,
        sort,
        due,
        search: search || undefined,
        tag: tag ?? undefined,
        organisation: organisation ?? undefined,
      },
      {
        getNextPageParam: (page) => page.next,
        placeholderData: keepPreviousData,
        staleTime: 30_000,
      },
    ),
  );
  const people = list.data?.pages.flatMap((page) => page.people) ?? [];
  const index = Math.max(0, Math.min(at, people.length - 1));
  const current = people[index];
  const open = (person: PersonRow) => go("people", person.address);
  const { write } = useContactThem();
  const field = useRef<HTMLInputElement>(null);
  const move = (by: 1 | -1) => setAt(Math.max(0, Math.min(people.length - 1, index + by)));
  useKeys(
    view.kind === "context"
      ? {
          j: () => move(1),
          ArrowDown: () => move(1),
          k: () => move(-1),
          ArrowUp: () => move(-1),
          Enter: current && (() => open(current)),
          o: current && (() => open(current)),
          w: current && (() => write(current)),
          f: () => field.current?.focus(),
        }
      : {},
    1,
  );
  const end = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    if (!hasNextPage || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && !isFetchingNextPage && fetchNextPage(),
      { rootMargin: "600px" },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const narrow = (change: () => void) => {
    change();
    setAt(0);
  };
  const isWide = useWide();
  const total = list.data?.pages[0]?.total;
  const chip = "btn h-8! px-3! max-wide:h-11!";

  return (
    <div className="h-full overflow-y-auto pt-5 pb-10 pl-2 wide:pl-4">
      <header className="px-3 pb-3 wide:pr-6 wide:pl-8">
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={field}
            type="search"
            className="input min-w-0 flex-1 basis-52 max-wide:basis-full"
            placeholder="Name, address, organisation or tag"
            aria-label="Find a person"
            aria-keyshortcuts="F"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && current) open(current);
              if (event.key === "ArrowDown") {
                event.preventDefault();
                field.current?.blur();
              }
            }}
          />
          {!due && (
            <Choose
              label="Sort by"
              shown={sorts.find((s) => s.id === sort)?.name ?? ""}
              options={sorts.map((s) => ({ id: s.id, name: s.name }))}
              value={sort}
              onChange={(id) => narrow(() => setSort(id as Sort))}
            />
          )}
          {Boolean(facets?.organisations.length) && (
            <Choose
              label="Organisation"
              shown={organisation ?? "All organisations"}
              options={[
                { id: "", name: "All organisations" },
                ...(facets?.organisations.map((o) => ({
                  id: o.name,
                  name: o.name,
                  count: o.count,
                })) ?? []),
              ]}
              value={organisation ?? ""}
              onChange={(id) => narrow(() => setOrganisation(id || null))}
            />
          )}
        </div>
        {Boolean(facets && (facets.tags.length || facets.due || due)) && (
          <fieldset className="mt-2.5 flex flex-wrap gap-1.5">
            <legend className="sr-only">Show only</legend>
            {(Boolean(facets?.due) || due) && (
              <button
                type="button"
                aria-pressed={due}
                className={clsx(chip, due ? "btn-go" : "btn-line")}
                onClick={() => go("people", due ? null : "due")}
              >
                Time to write
                {facets?.due ? <span className="font-normal">{facets.due}</span> : null}
              </button>
            )}
            {facets?.tags.map((t) => (
              <button
                key={t.name}
                type="button"
                aria-pressed={tag === t.name}
                className={clsx(chip, tag === t.name ? "btn-go" : "btn-line")}
                onClick={() => narrow(() => setTag(tag === t.name ? null : t.name))}
              >
                {t.name} <span className="font-normal">{t.count}</span>
              </button>
            ))}
          </fieldset>
        )}
        <SamePerson />
        {total !== undefined && (
          <p className="pt-3 text-soft" aria-live="polite">
            {plural(total, "person", "people")}
          </p>
        )}
      </header>
      {list.isPending ? (
        <ListSkeleton />
      ) : list.isError ? (
        <div className="grid justify-items-start gap-4 px-3 pt-6 wide:pl-8">
          <p role="alert">{list.error.message}</p>
          <button type="button" className="btn btn-go" onClick={() => list.refetch()}>
            Try again
          </button>
        </div>
      ) : (
        <ul aria-label="People">
          {people.map((person, i) => (
            <Row
              key={person.address}
              person={person}
              current={i === index}
              onOpen={() => {
                setAt(i);
                open(person);
              }}
            />
          ))}
        </ul>
      )}
      {!list.isPending && !people.length && !list.isError && (
        <p className="px-3 pt-6 text-lg text-soft wide:pl-8">
          {due
            ? "Nobody is waiting to hear from you."
            : search || tag || organisation
              ? "Nobody fits. Try fewer words."
              : "People you write with show up here."}
        </p>
      )}
      {hasNextPage && (
        <div ref={end} className="p-6 text-soft">
          Loading more people
        </div>
      )}
      {current && isWide && (
        <Side>
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-6 pb-8">
              <p className="text-soft">{current.organisation ?? current.address}</p>
              <h2 className="mt-1 mb-6 text-xl font-semibold text-balance">{current.name}</h2>
              <Mine key={current.address} address={current.address} short />
            </div>
            <Acts>
              <Act name="Open" keys="O" onClick={() => open(current)} />
              <Act name="Write" keys="W" onClick={() => write(current)} />
            </Acts>
          </div>
        </Side>
      )}
    </div>
  );
}

function Row({
  person,
  current,
  onOpen,
}: {
  person: PersonRow;
  current: boolean;
  onOpen: () => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const isDue = person.dueAt && person.dueAt <= new Date();
  return (
    <li
      ref={row}
      className={clsx(
        "scroll-my-2 rounded-l-lg",
        current
          ? "wide:field max-wide:mr-2 max-wide:rounded-lg max-wide:hover:bg-hover"
          : "mr-2 rounded-lg hover:bg-hover",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-current={current || undefined}
        className={clsx(
          "flex w-full items-baseline gap-x-3 gap-y-0.5 rounded-md py-2.5 pr-4 pl-3 text-left -outline-offset-2 max-wide:flex-wrap wide:pl-8",
          current ? "wide:pr-8" : "wide:pr-6",
        )}
      >
        <span className="min-w-0 truncate font-semibold wide:w-48 wide:shrink-0 max-wide:flex-1">
          {person.name}
        </span>
        <span className="min-w-0 flex-1 truncate text-soft max-wide:order-last max-wide:w-full max-wide:flex-none">
          {person.name === person.address ? "" : (person.organisation ?? person.address)}
          {(person.waitingSince || isDue) && (
            <span className="ml-2.5 font-medium text-ink wide:hidden">
              {person.waitingSince ? `Waits ${silence(person.waitingSince)}` : "Time to write"}
            </span>
          )}
          {person.tags.length > 0 && (
            <span className="ml-2.5 font-medium text-ink">{person.tags.join(", ")}</span>
          )}
        </span>
        <span className="shrink-0 text-sm font-semibold max-wide:hidden">
          {person.waitingSince
            ? `Waits ${silence(person.waitingSince)}`
            : isDue
              ? "Time to write"
              : ""}
        </span>
        <span className="w-20 shrink-0 text-right text-sm text-soft max-wide:hidden">
          {plural(person.received + person.sent, "email")}
        </span>
        <span className="w-20 shrink-0 text-right text-sm text-soft max-wide:w-auto">
          {shortTime(person.lastAt)}
        </span>
      </button>
    </li>
  );
}

function Choose({
  label,
  shown,
  options,
  value,
  onChange,
}: {
  label: string;
  shown: string;
  options: { id: string; name: string; count?: number }[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger className="btn btn-line max-w-56 min-w-0" aria-label={`${label}: ${shown}`}>
        <span className="truncate">{shown}</span>
        <CaretDown size={11} weight="bold" className="shrink-0" aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" collisionPadding={12} className="z-50">
          <Menu.Popup className="popup max-h-[min(24rem,60dvh,var(--available-height))] overflow-y-auto">
            <Menu.RadioGroup value={value} onValueChange={onChange}>
              {options.map((option) => (
                <Menu.RadioItem
                  key={option.id}
                  value={option.id}
                  closeOnClick
                  className="popup-item max-wide:min-h-11!"
                >
                  <span className="min-w-0 flex-1 truncate">{option.name}</span>
                  {option.count && <span className="text-sm text-soft">{option.count}</span>}
                  <Check
                    size={13}
                    weight="bold"
                    aria-hidden="true"
                    className={option.id === value ? "" : "invisible"}
                  />
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
