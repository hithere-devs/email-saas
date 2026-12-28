/** Its own page. `part` is what comes after the name in the address. */
export function CalendarPage({ part }: { part: string | null }) {
  return <div className="column pt-10">{part}</div>;
}
