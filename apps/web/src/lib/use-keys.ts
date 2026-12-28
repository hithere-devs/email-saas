import { useEffect, useRef } from "react";

type Keys = Record<string, (() => unknown) | false | null | undefined>;

type Layer = { current: Keys; level: number };
let layers: Layer[] = [];
const typing = "input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable=true]";

function onKey(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
  const target = event.target as HTMLElement;
  if (target.closest(`${typing}, [role=menu], [role=dialog]`)) return;
  // Enter keeps its normal meaning on a focused control.
  if (event.key === "Enter" && target.closest("button, a, input")) return;
  if (press(event.key)) event.preventDefault();
}

/** Does what a key would do, so the command list and the keyboard never disagree. */
export function press(key: string) {
  const run = layers.map((layer) => layer.current[key]).find(Boolean);
  if (run) run();
  return Boolean(run);
}

/** Single-key shortcuts. A higher level answers first, so a card's keys win over the window's. */
export function useKeys(keys: Keys, level = 0) {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    const layer: Layer = {
      level,
      get current() {
        return latest.current;
      },
    };
    if (!layers.length) window.addEventListener("keydown", onKey);
    layers = [layer, ...layers].sort((a, b) => b.level - a.level);
    return () => {
      layers = layers.filter((other) => other !== layer);
      if (!layers.length) window.removeEventListener("keydown", onKey);
    };
  }, [level]);
}
