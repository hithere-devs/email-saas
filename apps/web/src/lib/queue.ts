/** The stops of Today, in order: each decision, each follow-up, one skim, then the end. */
export type Stop = { kind: "card"; id: string } | { kind: "skim" } | { kind: "end" };

export const stopId = (stop: Stop) => (stop.kind === "card" ? stop.id : stop.kind);

export function listStops(cardIds: string[], hasSkim: boolean): Stop[] {
  return [
    ...cardIds.map((id): Stop => ({ kind: "card", id })),
    ...(hasSkim ? [{ kind: "skim" } as const] : []),
    { kind: "end" },
  ];
}

/**
 * Where the reader is. When the stop they were on is gone, the one that took its place is next,
 * so finishing a card always brings in the following one.
 */
export function placeInQueue(stops: Stop[], at: string | null, lastIndex: number) {
  const found = at === null ? 0 : stops.findIndex((stop) => stopId(stop) === at);
  return found >= 0 ? found : Math.min(lastIndex, stops.length - 1);
}
