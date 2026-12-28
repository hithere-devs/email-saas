import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { plural } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { usePeopleActions } from "./shared";

/** Addresses that may be one person, with the question whether they are. Never joins by itself. */
export function SamePerson({ address }: { address?: string }) {
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.people.same.queryOptions(address ? { address } : {}, { staleTime: 5 * 60_000 }),
  );
  const { join, apart } = usePeopleActions();
  const [open, setOpen] = useState(false);
  const pairs =
    data?.flatMap(({ person, others }) => others.map((other) => ({ person, other }))) ?? [];
  if (!pairs.length) return null;
  const busy = join.isPending || apart.isPending;
  const questions = (
    <ul className="grid gap-2">
      {pairs.map(({ person, other }) => (
        <li
          key={`${person.address} ${other.address}`}
          className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-hover py-2 pr-2 pl-4"
        >
          <p className="min-w-0 flex-1 basis-64 text-pretty">
            {address ? (
              <>
                <span className="font-semibold break-all">{other.address}</span> has the same name.
                Is it the same person?
              </>
            ) : (
              <>
                <span className="font-semibold">{person.name}</span>{" "}
                <span className="break-all text-soft">
                  {person.address} and {other.address}
                </span>
              </>
            )}
          </p>
          <span className="flex gap-1">
            <button
              type="button"
              className="btn btn-line"
              disabled={busy}
              onClick={() => join.mutate({ address: person.address, other: other.address })}
            >
              Join them
            </button>
            <button
              type="button"
              className="btn btn-text"
              disabled={busy}
              onClick={() => apart.mutate({ address: person.address, other: other.address })}
            >
              Not the same
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
  if (address) return <div className="mt-5">{questions}</div>;
  return (
    <div className="mt-3">
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {plural(pairs.length, "person seems", "people seem")} to be here twice
      </button>
      {open && <div className="mt-2.5">{questions}</div>}
    </div>
  );
}
