import { WarningCircle } from "@phosphor-icons/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTRPC } from "@/lib/trpc";
import { useIsOn } from "@/lib/use-features";
import type { Draft } from "../../mail/composer";

const why = {
  failed: "earlier mail could not be delivered",
  opted_out: "they asked not to get automatic mail",
  person: "you put them there",
};

/** What to look at before an email leaves. Only advice: it never stops anyone from sending. */
export function DraftAdvice({ draft }: { draft: Draft }) {
  const trpc = useTRPC();
  const on = useIsOn("health");
  const { subject, html } = draft;
  const to = [...draft.to, ...draft.cc, ...draft.bcc].map((p) => p.address);
  const asked = JSON.stringify({ to, subject, html });
  // Looked at when the typing rests, not for every letter.
  const [settled, setSettled] = useState(asked);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(asked), 1200);
    return () => clearTimeout(timer);
  }, [asked]);
  const { data } = useQuery(
    trpc.health.look.queryOptions(
      JSON.parse(settled) as { to: string[]; subject: string; html: string },
      {
        enabled: on,
        placeholderData: keepPreviousData,
      },
    ),
  );
  if (!on || !data || !(data.advice.length + data.never.length)) return null;
  return (
    <ul
      className="grid gap-1 px-1 pb-2 text-sm"
      aria-label="Before you send this"
      aria-live="polite"
    >
      {data.never.map((n) => (
        <li key={n.address} className="flex gap-2 font-medium text-ember">
          <WarningCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {n.address} is on your never write to list, because {why[n.why]}.
          </span>
        </li>
      ))}
      {data.advice.map((a) => (
        <li key={a.about} className="flex gap-2 text-soft">
          <WarningCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="text-pretty">{a.text}</span>
        </li>
      ))}
    </ul>
  );
}
