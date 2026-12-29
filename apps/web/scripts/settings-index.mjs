/*
 * Collects the name and explanation of every setting from the pages themselves, for the search on top
 * of the settings. Run `pnpm --filter @hithere/web settings` after changing one. A test checks it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const src = join(fileURLToPath(import.meta.url), "../../src");
const file = join(src, "lib/settings-index.json");
const mail = (name, from, to) => ({ path: `components/mail/${name}.tsx`, from, to });
const pages = {
  general: mail("settings", "function General(", "function Sending("),
  sending: mail("settings", "function Sending(", "function TrackingWay("),
  agent: mail("agent-settings", "export function AgentPage(", "export function MemoryPage("),
  texts: { path: "components/mail/saved-texts.tsx" },
  "": mail("mailbox-settings"),
  ...Object.fromEntries(
    [
      "followups",
      "calendar",
      "people",
      "health",
      "documents",
      "phone",
      "services",
      "team",
      "promises",
      "screener",
      "away",
      "voice",
      "apps",
    ].map((id) => [id, { path: `components/features/${id}/settings.tsx` }]),
  ),
};
/** Names that are put together while the page is drawn, so they can't be read from it. */
const more = [
  {
    page: "phone",
    title: "Swipe a conversation to the right",
    text: "Done, snooze, trash or star.",
  },
  {
    page: "phone",
    title: "Swipe a conversation to the left",
    text: "Done, snooze, trash or star.",
  },
  { page: "health", title: "For each mailbox", text: "How many emails a day while it grows." },
];
const plain = (text = "") => text.replace(/\s+/g, " ").trim();

export function collect() {
  const found = Object.entries(pages).flatMap(([page, { path, from, to }]) => {
    let code = readFileSync(join(src, path), "utf8");
    if (from) code = code.slice(code.indexOf(from), to ? code.indexOf(to) : undefined);
    const seen = new Set();
    return [
      ...code.matchAll(
        /<(?:Setting|SwitchSetting|Group)\b((?:[^>"{]|"[^"]*"|\{(?:[^{}]|\{[^{}]*\})*\}|=>)*)/g,
      ),
    ].flatMap(([, props]) => {
      const title = plain(props.match(/\btitle="([^"]+)"/)?.[1]);
      const text = plain(props.match(/\btext="([^"]+)"/)?.[1]);
      if (!title || seen.has(title)) return [];
      seen.add(title);
      return [{ page, title, text }];
    });
  });
  return [...found, ...more];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const all = collect();
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  console.log(`${all.length} settings on ${new Set(all.map((s) => s.page)).size} pages`);
}
