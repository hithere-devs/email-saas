import { useParams, useSearch } from "@tanstack/react-router";
import { router } from "@/router";

export const lanes = [
  { id: "reply", name: "Reply", empty: "Nobody is waiting for you" },
  { id: "waiting", name: "Waiting", empty: "You aren't waiting on anyone" },
  { id: "read", name: "Read", empty: "Nothing new to read" },
  { id: "rest", name: "Rest", empty: "No newsletters or offers" },
] as const;

export const folders = [
  { id: "snoozed", name: "Snoozed", empty: "Snoozed mail waits here until its time" },
  { id: "starred", name: "Starred", empty: "Starred conversations stay here" },
  { id: "drafts", name: "Drafts", empty: "No drafts, and nothing waiting to send" },
  { id: "sent", name: "Sent", empty: "Mail you send shows up here" },
  { id: "done", name: "Done", empty: "Finished conversations go here" },
  { id: "trash", name: "Trash", empty: "Trash is empty" },
] as const;

const screens = [
  { id: "today", name: "Today", empty: "" },
  { id: "autopilot", name: "Autopilot", empty: "" },
  { id: "tasks", name: "Tasks", empty: "" },
  { id: "settings", name: "Settings", empty: "" },
  // Pages of features. They are only in the menus while the feature is on.
  { id: "followups", name: "Follow-ups", empty: "" },
  { id: "calendar", name: "Calendar", empty: "" },
  { id: "people", name: "People", empty: "" },
  { id: "health", name: "Sender health", empty: "" },
  { id: "team", name: "Shared mailboxes", empty: "" },
] as const;

export const places = [...screens, ...lanes, ...folders];
export type LaneId = (typeof lanes)[number]["id"];
export type Place = (typeof places)[number]["id"];
/** Places that are a list of conversations the server can page through. */
export type ListPlace = Exclude<
  (typeof lanes)[number] | (typeof folders)[number],
  { id: "drafts" }
>["id"];
export type FeaturePlace = "followups" | "calendar" | "people" | "health" | "team";
const featurePlaces: Place[] = ["followups", "calendar", "people", "health", "team"];
export const isFeaturePlace = (place: Place): place is FeaturePlace =>
  featurePlaces.includes(place);

export const isLane = (place: Place): place is LaneId => lanes.some((lane) => lane.id === place);

/** Places that show conversations. The others use the second part of the address for themselves. */
export const hasThreads = (place: Place) =>
  place !== "autopilot" && place !== "settings" && place !== "tasks" && !isFeaturePlace(place);

/** The address bar is the only record of where you are, so Back and reload always work. */
export function useRoute() {
  const { place: asked, threadId: part } = useParams({ strict: false });
  const { task, list, call } = useSearch({ strict: false }) as Beside;
  const place = places.find((p) => p.id === asked)?.id ?? ("today" as Place);
  return {
    place,
    threadId: hasThreads(place) ? (part ?? null) : null,
    /** Which page of the settings is open. */
    section: place === "settings" ? (part ?? null) : null,
    /** What is open on the page of a feature, such as a person. */
    part: isFeaturePlace(place) ? (part ?? null) : null,
    /** The task that is open on your side. */
    task: task ?? null,
    /** Something of a task that fills the page: a list it made, or emails to look through. */
    page: place === "tasks" && part && (list || call) ? { task: part, list, call } : null,
  };
}

type Beside = { task?: string; list?: string; call?: string };
/** Both sides fit next to each other. On a phone, opening one closes the other. */
export const isWide = () => window.matchMedia("(width >= 56rem)").matches;

/**
 * Opens a place, and in it a conversation or a page of the settings. An open task stays open, unless
 * the place needs your side for itself.
 */
export function go(
  place: Place,
  part?: string | null,
  { replace = false, alone = false }: { replace?: boolean; alone?: boolean } = {},
) {
  const search = ({ task }: Beside): Beside => (isWide() && !alone ? { task } : {});
  if (part)
    router.navigate({
      to: "/mail/$place/$threadId",
      params: { place, threadId: part },
      search,
      replace,
    });
  else router.navigate({ to: "/mail/$place", params: { place }, search, replace });
}

/** Opens a task on your side, next to whatever is on theirs. Null closes it. */
export const openTask = (task: string | null, { replace = !task } = {}) =>
  router.navigate({
    to: ".",
    search: (now: Beside) => ({ ...now, task: task ?? undefined }),
    replace,
  });

let cameFrom = { place: "tasks", part: "" };
/** Opens a list or a set of emails of a task as a page. */
export function openTaskPage(
  task: string,
  what: { list: string } | { call: string },
  { replace = false } = {},
) {
  const { pathname, search } = router.state.location;
  const { list, call } = search as Beside;
  const [, , place = "tasks", part = ""] = pathname.split("/");
  if (!list && !call) cameFrom = { place, part };
  return router.navigate({
    to: "/mail/$place/$threadId",
    params: { place: "tasks", threadId: task },
    search: (now: Beside) => ({ ...what, task: isWide() ? task : replace ? now.task : undefined }),
    replace,
  });
}

/** Goes back to what was on screen before such a page. On a phone that is the task itself. */
export function leaveTaskPage(task: string) {
  const { place, part } = cameFrom;
  const search = ({ task: open }: Beside): Beside => ({ task: isWide() ? open : task });
  if (part)
    router.navigate({
      to: "/mail/$place/$threadId",
      params: { place, threadId: decodeURIComponent(part) },
      search,
    });
  else router.navigate({ to: "/mail/$place", params: { place }, search });
}
