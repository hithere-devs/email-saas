import { useCallback } from "react";
import { go } from "./routes";

/** Settings found by searching: the page they are on, and their name. */
export type FoundSetting = { page: string; title: string; text: string };

let wanted: string | null = null;
/** Opens the page of a setting, and brings the setting itself into view. */
export function showSetting({ page, title }: Pick<FoundSetting, "page" | "title">) {
  wanted = title;
  go("settings", page);
  // The page may be open already, and then nothing is drawn anew.
  for (const el of document.querySelectorAll<HTMLElement>("[data-setting]"))
    if (el.dataset.setting === title) reveal(el);
}

function reveal(el: HTMLElement) {
  wanted = null;
  const more = el.closest("details");
  if (more) more.open = true;
  requestAnimationFrame(() => {
    el.scrollIntoView({ block: "center" });
    el.classList.remove("found");
    // Read once, so the browser starts the animation again.
    void el.offsetWidth;
    el.classList.add("found");
  });
}

/** Marks where a setting is, and shows it when someone was looking for it. */
export const useWanted = (title: string) =>
  useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      el.dataset.setting = title;
      if (wanted === title) reveal(el);
    },
    [title],
  );

/** Every word has to be there, in the name or in what it says about it. Names count more. */
export function findSettings(all: FoundSetting[], text: string) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return [];
  return all
    .flatMap((setting) => {
      const title = setting.title.toLowerCase();
      const rest = `${title} ${setting.text.toLowerCase()}`;
      if (!words.every((word) => rest.includes(word))) return [];
      return [{ setting, score: words.filter((word) => title.includes(word)).length }];
    })
    .sort((a, b) => b.score - a.score)
    .map(({ setting }) => setting)
    .slice(0, 12);
}
