import { CaretRight } from "@phosphor-icons/react";
import { featureList } from "@/lib/features";
import { go } from "@/lib/routes";
import { useFeatures, useUpdateFeature } from "@/lib/use-features";
import { Title } from "../mail/agent-settings";
import { Switch } from "../mail/controls";

/** Every feature in one place, each with a switch and a way to its settings. */
export function FeaturesOverview() {
  const features = useFeatures();
  const update = useUpdateFeature();
  return (
    <>
      <Title text="Turn on what you want to use. Everything here starts off, and does nothing until you say so.">
        Features
      </Title>
      <ul className="border-t">
        {featureList.map(({ id, name, line, icon: FeatureIcon }) => (
          <li key={id} className="flex items-center gap-4 border-b">
            <button
              type="button"
              className="-ml-3 flex min-w-0 flex-1 items-center gap-4 rounded-md py-3.5 pr-2 pl-3 text-left hover:bg-hover"
              onClick={() => go("settings", id)}
            >
              <FeatureIcon size={22} className="shrink-0 text-soft" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-lg font-semibold">{name}</span>
                <span className="block text-pretty text-soft">{line}</span>
              </span>
              <CaretRight size={15} className="shrink-0 text-soft" aria-hidden="true" />
            </button>
            {features && (
              <Switch
                label={name}
                on={features[id].on}
                onChange={(on) => update({ name: id, on })}
              />
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
