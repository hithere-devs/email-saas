import { useParams } from "@tanstack/react-router";
import { router } from "@/router";

export const lanes = [
  { id: "reply", name: "Reply", empty: "Nobody is waiting for you." },
  { id: "waiting", name: "Waiting", empty: "You aren't waiting on anyone." },
  { id: "read", name: "Read", empty: "You're all caught up." },
  { id: "rest", name: "Rest", empty: "No newsletters or offers." },
] as const;

export const folders = [
  { id: "snoozed", name: "Snoozed", empty: "Snooze a conversation and it waits here." },
  { id: "starred", name: "Starred", empty: "Star a conversation to keep it close." },
  { id: "drafts", name: "Drafts", empty: "No drafts and nothing waiting to send." },
  { id: "sent", name: "Sent", empty: "Mail you send shows up here." },
  { id: "done", name: "Done", empty: "Finished conversations go here." },
  { id: "trash", name: "Trash", empty: "Trash is empty." },
] as const;

export const places = [...lanes, ...folders];
export type LaneId = (typeof lanes)[number]["id"];
export type Place = (typeof places)[number]["id"];

export const isLane = (place: Place): place is LaneId => lanes.some((lane) => lane.id === place);

/** The address bar is the only record of where you are, so Back and reload always work. */
export function useRoute() {
  const { place, threadId } = useParams({ strict: false });
  return {
    place: places.find((p) => p.id === place)?.id ?? ("reply" as Place),
    threadId: threadId ?? null,
  };
}

export function go(place: Place, threadId?: string | null, { replace = false } = {}) {
  if (threadId)
    router.navigate({ to: "/mail/$place/$threadId", params: { place, threadId }, replace });
  else router.navigate({ to: "/mail/$place", params: { place }, replace });
}
