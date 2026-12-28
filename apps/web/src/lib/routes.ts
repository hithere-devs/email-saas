import { useParams } from "@tanstack/react-router";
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
] as const;

export const places = [...screens, ...lanes, ...folders];
export type LaneId = (typeof lanes)[number]["id"];
export type Place = (typeof places)[number]["id"];
/** Places that are a list of conversations the server can page through. */
export type ListPlace = Exclude<Place, "today" | "autopilot" | "drafts">;

export const isLane = (place: Place): place is LaneId => lanes.some((lane) => lane.id === place);

/** The address bar is the only record of where you are, so Back and reload always work. */
export function useRoute() {
  const { place, threadId } = useParams({ strict: false });
  return {
    place: places.find((p) => p.id === place)?.id ?? ("today" as Place),
    threadId: threadId ?? null,
  };
}

export function go(place: Place, threadId?: string | null, { replace = false } = {}) {
  if (threadId)
    router.navigate({ to: "/mail/$place/$threadId", params: { place, threadId }, replace });
  else router.navigate({ to: "/mail/$place", params: { place }, replace });
}
