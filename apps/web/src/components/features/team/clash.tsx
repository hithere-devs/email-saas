import { clashText } from "@/lib/team";
import type { TeamClash } from "@/lib/trpc";

/** Someone else is busy with it. Said right where the answer is about to be sent. */
export function ClashNote({
  clash,
  anyway,
  drop,
}: {
  clash: TeamClash;
  anyway: () => void;
  drop: () => void;
}) {
  if (!clash) return null;
  return (
    <div role="alert" className="mt-3 mb-1 rounded-md border border-soft px-3 py-2.5">
      <p className="font-semibold text-ember">{clashText(clash)}</p>
      <p className="text-soft">Two answers can confuse people.</p>
      <div className="mt-2 flex flex-wrap gap-1">
        <button type="button" className="btn btn-line" onClick={anyway}>
          Send mine as well
        </button>
        <button type="button" className="btn btn-text" onClick={drop}>
          Not now
        </button>
      </div>
    </div>
  );
}
