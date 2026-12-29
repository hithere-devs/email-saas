import clsx from "clsx";
import { families, go, headOf, isFeaturePlace, type Place, places } from "@/lib/routes";
import { useFeatures } from "@/lib/use-features";

/** The pages that share a place in the menu, as far as they are turned on. */
export function useFamily(place: Place) {
  const features = useFeatures();
  const all = families[headOf(place)] ?? [];
  const here = all.filter((id) => !isFeaturePlace(id) || features?.[id].on || id === place);
  return here.length > 1 ? here : [];
}

/** Moves between pages that belong together, such as Waiting, Follow-ups and Promises. */
export function Family({ place }: { place: Place }) {
  const family = useFamily(place);
  if (!family.length) return null;
  return (
    <nav
      aria-label={`${places.find((p) => p.id === headOf(place))?.name} pages`}
      className="flex shrink-0 gap-5 overflow-x-auto border-b px-5 [scrollbar-width:none] wide:px-12"
    >
      {family.map((id) => {
        const on = id === place;
        return (
          <button
            key={id}
            type="button"
            aria-current={on ? "page" : undefined}
            className={clsx(
              "-mb-px h-10 shrink-0 border-b-2 pt-0.5",
              on ? "border-ink font-semibold" : "border-transparent text-soft hover:text-ink",
            )}
            onClick={() => go(id)}
          >
            {places.find((p) => p.id === id)?.name}
          </button>
        );
      })}
    </nav>
  );
}
