import { GoogleCalendar, type GoogleEvent, type GoogleTime } from "./google";
import { fromWall } from "./time";

type Kept = GoogleEvent & { changed: number };

/** Google gives back moments with an offset, also when it was given the clock of a place. */
function settled(time?: GoogleTime): GoogleTime | undefined {
  if (time?.date) return { date: time.date };
  if (!time?.dateTime) return undefined;
  const { dateTime, timeZone = "UTC" } = time;
  const whole = /Z$|[+-]\d\d:\d\d$/.test(dateTime);
  const at = whole ? dateTime : fromWall(Date.parse(`${dateTime}Z`), timeZone).toISOString();
  return { dateTime: at, timeZone: time.timeZone };
}

/** A small Google Calendar for tests: calendars, changes since a bookmark, and guests to be told. */
export class FakeCalendar {
  calendars = [
    {
      id: "sam@gmail.example",
      summary: "Sam",
      primary: true,
      selected: true,
      accessRole: "owner",
      timeZone: "Europe/Berlin",
    },
    {
      id: "holidays",
      summary: "Holidays",
      selected: true,
      accessRole: "reader",
      timeZone: "Europe/Berlin",
    },
  ];
  events = new Map<string, Kept[]>();
  requests: string[] = [];
  /** What guests would have been sent. */
  told: string[] = [];
  oldest = 0;
  before: (request: string) => Response | undefined = () => undefined;
  private clock = 0;
  private count = 0;

  put(event: Partial<GoogleEvent>, calendar = "sam@gmail.example") {
    const list = this.events.get(calendar) ?? [];
    this.events.set(calendar, list);
    const id = event.id ?? `e${++this.count}`;
    const old = list.find((e) => e.id === id);
    const next: Kept = {
      status: "confirmed",
      iCalUID: `${id}@google.com`,
      organizer: { email: calendar, self: true },
      ...old,
      ...event,
      id,
      changed: ++this.clock,
    };
    next.start = settled(next.start);
    next.end = settled(next.end);
    if (old) list[list.indexOf(old)] = next;
    else list.push(next);
    return next;
  }
  get = (id: string, calendar = "sam@gmail.example") =>
    this.events.get(calendar)?.find((e) => e.id === id);

  client = () =>
    new GoogleCalendar({
      token: async () => "token",
      pause: 1,
      fetch: (async (input: string | URL | Request, init?: RequestInit) =>
        this.answer(new URL(String(input)), init)) as typeof fetch,
    });

  answer(url: URL, init?: RequestInit): Response {
    const method = init?.method ?? "GET";
    const path = url.pathname.replace("/calendar/v3/", "");
    const request = `${method} ${path}${url.search}`;
    this.requests.push(request);
    const other = this.before(request);
    if (other) return other;
    const refuse = (status: number, reason: string) =>
      Response.json({ error: { message: reason, errors: [{ reason }] } }, { status });
    if (path === "users/me/calendarList") return Response.json({ items: this.calendars });
    const [, calendar = "", , id, part] = path.split("/").map(decodeURIComponent);
    const list = this.events.get(calendar) ?? [];
    const body = init?.body ? (JSON.parse(String(init.body)) as Partial<GoogleEvent>) : {};
    const tell = url.searchParams.get("sendUpdates");
    const shown = ({ changed: _, ...event }: Kept) => event;
    if (!id && method === "GET") {
      const uid = url.searchParams.get("iCalUID");
      if (uid)
        return Response.json({
          items: list.filter((e) => e.iCalUID === uid && e.status !== "cancelled").map(shown),
        });
      const token = url.searchParams.get("syncToken");
      if (token && Number(token) < this.oldest) return refuse(410, "fullSyncRequired");
      const items = list
        .filter((e) => (token ? e.changed > Number(token) : true))
        .filter((e) => token || e.status !== "cancelled" || e.recurringEventId)
        // Something deleted comes with little more than its ID.
        .map((e) =>
          e.status === "cancelled"
            ? {
                id: e.id,
                status: e.status,
                recurringEventId: e.recurringEventId,
                originalStartTime: e.originalStartTime,
              }
            : shown(e),
        );
      return Response.json({ items, nextSyncToken: String(this.clock) });
    }
    if (method === "POST") {
      const made = this.put(
        {
          ...body,
          ...(id === "import" && { organizer: body.organizer }),
          ...("conferenceData" in body && { hangoutLink: "https://meet.google.com/new-call" }),
        },
        calendar,
      );
      if (tell === "all") this.told.push(`invited ${made.attendees?.map((a) => a.email)}`);
      return Response.json(shown(made));
    }
    const instance = id?.match(/^(.+)_(\d{8}(?:T\d{6}Z)?)$/);
    const found =
      list.find((e) => e.id === id) ??
      (instance ? list.find((e) => e.id === instance[1]) : undefined);
    if (!found || !id) return refuse(404, "notFound");
    if (part === "instances") {
      const original = url.searchParams.get("originalStart") ?? "";
      const at = original.length === 10 ? original : new Date(original).toISOString();
      const key = at.replace(/[-:]|\.\d{3}/g, "");
      return Response.json({
        items: [
          shown(
            this.get(`${id}_${key}`, calendar) ?? {
              ...found,
              id: `${id}_${key}`,
              recurrence: undefined,
              recurringEventId: id,
              originalStartTime: original.length === 10 ? { date: at } : { dateTime: at },
            },
          ),
        ],
      });
    }
    if (method === "GET") return Response.json(shown(found));
    if (method === "DELETE") {
      if (tell === "all") this.told.push(`cancelled ${found.attendees?.map((a) => a.email)}`);
      this.put({ ...found, id, ...one(found, id, instance?.[2]), status: "cancelled" }, calendar);
      return new Response(null, { status: 204 });
    }
    if (found.organizer && !found.organizer.self && (body.summary || body.start))
      return refuse(403, "forbiddenForNonOrganizer");
    const saved = this.put({ ...found, ...one(found, id, instance?.[2]), ...body, id }, calendar);
    if (tell === "all") this.told.push(`changed ${saved.attendees?.map((a) => a.email)}`);
    return Response.json(shown(saved));
  }
}

/** Changing one time of a series makes an event of its own at Google. */
function one(found: Kept, id: string, key?: string): Partial<GoogleEvent> {
  if (!key || found.id === id) return {};
  const at = key.replace(
    /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/,
    (_, y, m, d, h, i, s) => (h ? `${y}-${m}-${d}T${h}:${i}:${s}.000Z` : `${y}-${m}-${d}`),
  );
  const start = at.length === 10 ? { date: at } : { dateTime: at };
  return { recurrence: undefined, recurringEventId: found.id, originalStartTime: start };
}
