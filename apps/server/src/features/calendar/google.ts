import { and, eq, isNotNull, notInArray } from "drizzle-orm";
import { getAuth } from "../../auth";
import type { Db } from "../../db";
import { calendar, calendarEvent, type EventAnswer, type Guest } from "../../db/schema";
import { type EventRow, type NewEvent, saveEvents } from "./events";
import { callLink, type WrittenEvent } from "./ics";
import { wallOf } from "./time";

/** Seeing which calendars there are, and reading and changing events on them. Nothing else. */
export const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];

export type GoogleTime = { date?: string; dateTime?: string; timeZone?: string };
export type GoogleEvent = {
  id: string;
  status?: string;
  iCalUID?: string;
  sequence?: number;
  summary?: string;
  description?: string;
  location?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  start?: GoogleTime;
  end?: GoogleTime;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: GoogleTime;
  organizer?: { email?: string; displayName?: string; self?: boolean };
  attendees?: {
    email?: string;
    displayName?: string;
    self?: boolean;
    resource?: boolean;
    optional?: boolean;
    responseStatus?: string;
    comment?: string;
  }[];
  guestsCanModify?: boolean;
  transparency?: string;
  eventType?: string;
  reminders?: { useDefault?: boolean; overrides?: { method: string; minutes: number }[] };
};
type GoogleCalendarEntry = {
  id: string;
  summary?: string;
  summaryOverride?: string;
  timeZone?: string;
  selected?: boolean;
  hidden?: boolean;
  primary?: boolean;
  accessRole?: string;
};

/** What went wrong, in a way that says who can put it right. */
export class CalendarProblem extends Error {
  constructor(
    /**
     * reconnect: access has ended. scope: calendars were left out when access was given.
     * off: the API is not turned on in the Google console. gone: it no longer exists.
     */
    readonly kind: "reconnect" | "scope" | "off" | "gone" | "restart" | "refused" | "busy",
    message: string,
  ) {
    super(message);
  }
}
const said = {
  reconnect: "Google no longer gives access to this calendar. Connect it again.",
  scope:
    "Google gave no access to your calendars. Connect again, and tick both boxes for Calendar when Google asks.",
  off: "The Google Calendar API is not turned on for this app. Turn it on in the Google console, under APIs and services, Library, Google Calendar API.",
  busy: "Google Calendar does not answer right now. Try again in a moment.",
};

export type GoogleOptions = {
  token: () => Promise<string>;
  fetch?: typeof fetch;
  pause?: number;
};
type Tell = "all" | "none";

export class GoogleCalendar {
  constructor(private options: GoogleOptions) {}

  private async call<T>(
    path: string,
    { method = "GET", body }: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const request = this.options.fetch ?? fetch;
    // Asking again is only safe when nothing could have been made twice.
    const tries = method === "POST" ? 1 : 3;
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      const token = await this.options.token();
      try {
        response = await request(`https://www.googleapis.com/calendar/v3/${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body !== undefined && { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        if (attempt >= tries) throw new CalendarProblem("busy", said.busy);
        await this.rest(attempt);
        continue;
      }
      if (response.ok) {
        const text = await response.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      const detail = (await response.json().catch(() => null)) as {
        error?: {
          message?: string;
          errors?: { reason?: string }[];
          details?: { reason?: string }[];
        };
      } | null;
      const reasons = [...(detail?.error?.errors ?? []), ...(detail?.error?.details ?? [])]
        .map((e) => e.reason ?? "")
        .join(" ");
      const { status } = response;
      if (status === 401) throw new CalendarProblem("reconnect", said.reconnect);
      if (/accessNotConfigured|SERVICE_DISABLED/i.test(reasons))
        throw new CalendarProblem("off", said.off);
      if (/insufficientPermissions|SCOPE_INSUFFICIENT/i.test(reasons))
        throw new CalendarProblem("scope", said.scope);
      const busy = status === 429 || status >= 500 || /rateLimit|quota/i.test(reasons);
      if (busy && attempt < tries) {
        await this.rest(attempt);
        continue;
      }
      if (busy) throw new CalendarProblem("busy", said.busy);
      if (status === 410 && !/deleted/i.test(reasons))
        throw new CalendarProblem("restart", "The bookmark is too old.");
      if (status === 404 || status === 410)
        throw new CalendarProblem("gone", "That event is no longer in Google Calendar.");
      throw new CalendarProblem(
        "refused",
        status === 403
          ? "Google does not allow that change. The event belongs to someone else."
          : `Google did not accept it${detail?.error?.message ? `: ${detail.error.message}` : "."}`,
      );
    }
  }
  private rest(attempt: number) {
    const wait = (this.options.pause ?? 1000) * 2 ** (attempt - 1) * (1 + Math.random() / 2);
    return new Promise((resolve) => setTimeout(resolve, wait));
  }

  async calendars() {
    const all: GoogleCalendarEntry[] = [];
    let page = "";
    do {
      const answer = await this.call<{ items?: GoogleCalendarEntry[]; nextPageToken?: string }>(
        `users/me/calendarList?maxResults=250${page && `&pageToken=${encodeURIComponent(page)}`}`,
      );
      all.push(...(answer.items ?? []));
      page = answer.nextPageToken ?? "";
    } while (page);
    return all.filter((c) => !c.hidden);
  }
  private events = (calendarId: string) => `calendars/${encodeURIComponent(calendarId)}/events`;

  changes(calendarId: string, from: { syncToken: string } | { timeMin: Date }, page?: string) {
    const params = new URLSearchParams({ maxResults: "1000" });
    if ("syncToken" in from) params.set("syncToken", from.syncToken);
    else params.set("timeMin", from.timeMin.toISOString());
    if (page) params.set("pageToken", page);
    return this.call<{ items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string }>(
      `${this.events(calendarId)}?${params}`,
    );
  }
  async byUid(calendarId: string, uid: string) {
    const params = new URLSearchParams({ iCalUID: uid });
    return (
      (await this.call<{ items?: GoogleEvent[] }>(`${this.events(calendarId)}?${params}`)).items ??
      []
    );
  }
  get = (calendarId: string, id: string) =>
    this.call<GoogleEvent>(`${this.events(calendarId)}/${encodeURIComponent(id)}`);
  /** One time of a series has an ID of its own, which Google has to be asked for. */
  async instance(calendarId: string, id: string, original: string, zone: string) {
    const start =
      original.length === 10
        ? original
        : `${new Date(wallOf(new Date(original), zone)).toISOString().slice(0, 19)}${offset(new Date(original), zone)}`;
    const params = new URLSearchParams({ originalStart: start });
    const { items } = await this.call<{ items?: GoogleEvent[] }>(
      `${this.events(calendarId)}/${encodeURIComponent(id)}/instances?${params}`,
    );
    const found = items?.[0];
    if (!found) throw new CalendarProblem("gone", "That time is no longer in Google Calendar.");
    return found;
  }
  // Google tells guests outside of it by itself unless it is told not to, so this is always said.
  insert = (calendarId: string, event: object, tell: Tell) =>
    this.call<GoogleEvent>(
      `${this.events(calendarId)}?sendUpdates=${tell}&conferenceDataVersion=1`,
      { method: "POST", body: event },
    );
  patch = (calendarId: string, id: string, event: object, tell: Tell) =>
    this.call<GoogleEvent>(
      `${this.events(calendarId)}/${encodeURIComponent(id)}?sendUpdates=${tell}&conferenceDataVersion=1`,
      { method: "PATCH", body: event },
    );
  /** Puts someone else's event on this calendar without telling anyone. */
  import = (calendarId: string, event: object) =>
    this.call<GoogleEvent>(`${this.events(calendarId)}/import`, { method: "POST", body: event });
  remove = (calendarId: string, id: string, tell: Tell) =>
    this.call<void>(`${this.events(calendarId)}/${encodeURIComponent(id)}?sendUpdates=${tell}`, {
      method: "DELETE",
    });
}

function offset(at: Date, zone: string) {
  const minutes = Math.round((wallOf(at, zone) - at.getTime()) / 60_000);
  const size = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(size / 60)).padStart(2, "0")}:${String(size % 60).padStart(2, "0")}`;
}

const tokens = new Map<string, { value: string; until: number }>();
/** Uses the tokens of the mailbox, which the sign-in library keeps encrypted and renews. */
export function googleFor(source: { accountId: string | null; userId: string; failures?: number }) {
  return new GoogleCalendar({
    token: async () => {
      const { accountId, userId } = source;
      if (!accountId) throw new CalendarProblem("reconnect", said.reconnect);
      const known = tokens.get(accountId);
      if (known && known.until > Date.now()) return known.value;
      try {
        const { accessToken } = await getAuth().api.getAccessToken({ body: { accountId, userId } });
        if (!accessToken) throw new Error("Google gave no access token.");
        tokens.set(accountId, { value: accessToken, until: Date.now() + 60_000 });
        return accessToken;
      } catch {
        // This also happens when Google cannot be reached, so do not give up at once.
        const lost = (source.failures ?? 0) + 1 >= 5;
        throw new CalendarProblem(lost ? "reconnect" : "busy", lost ? said.reconnect : said.busy);
      }
    },
  });
}
export const forgetTokens = () => tokens.clear();
export type ConnectCalendar = typeof googleFor;

const answers: Record<string, EventAnswer> = {
  accepted: "yes",
  declined: "no",
  tentative: "maybe",
  needsAction: "none",
};
const inGoogle: Record<EventAnswer, string> = {
  yes: "accepted",
  no: "declined",
  maybe: "tentative",
  none: "needsAction",
};

const moment = (time: GoogleTime | undefined) =>
  time?.date
    ? new Date(`${time.date}T00:00Z`)
    : time?.dateTime
      ? new Date(time.dateTime)
      : undefined;

/** Google's way of saying it, turned into a row. Null for something without a time. */
export function fromGoogle(
  event: GoogleEvent,
  target: { id: string; timeZone: string },
): NewEvent | null {
  const planned = moment(event.originalStartTime);
  const original = !event.recurringEventId
    ? ""
    : event.originalStartTime?.date
      ? event.originalStartTime.date
      : (planned?.toISOString() ?? "");
  const startAt = moment(event.start) ?? planned;
  if (!startAt || !(event.iCalUID || event.recurringEventId)) return null;
  const allDay = Boolean(event.start?.date ?? event.originalStartTime?.date);
  const guests: Guest[] = (event.attendees ?? []).flatMap((a) =>
    a.email && !a.resource
      ? {
          address: a.email.toLowerCase(),
          name: a.displayName ?? "",
          answer: answers[a.responseStatus ?? ""] ?? "none",
          ...(a.optional && { optional: true }),
          ...(a.self && { self: true }),
          ...(a.comment && { note: a.comment.slice(0, 500) }),
        }
      : [],
  );
  const mine = !event.organizer || Boolean(event.organizer.self);
  const { description = "", location = "" } = event;
  const text = description.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, "");
  const video = event.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri;
  const popup = event.reminders?.useDefault
    ? undefined
    : event.reminders?.overrides?.map((r) => r.minutes);
  return {
    calendarId: target.id,
    externalId: event.id,
    uid: event.iCalUID ?? "",
    original,
    sequence: event.sequence ?? 0,
    status:
      event.status === "cancelled"
        ? "cancelled"
        : event.status === "tentative"
          ? "tentative"
          : "confirmed",
    title: event.summary?.slice(0, 500) || "No title",
    description: text.slice(0, 8000),
    place: location.slice(0, 500),
    link: callLink({ place: location, description: text, extra: event.hangoutLink ?? video }),
    allDay,
    startAt,
    endAt: moment(event.end) ?? startAt,
    timeZone: allDay ? "UTC" : (event.start?.timeZone ?? target.timeZone),
    rules: event.recurrence ?? [],
    organizer: event.organizer?.email
      ? { address: event.organizer.email.toLowerCase(), name: event.organizer.displayName ?? "" }
      : null,
    mine,
    guests,
    // On an event of their own the organizer counts as coming, and nobody asked them.
    answer: mine ? null : (guests.find((g) => g.self)?.answer ?? null),
    // Where someone works from says nothing about being busy.
    free: event.transparency === "transparent" || event.eventType === "workingLocation",
    remindBefore: popup?.length ? Math.max(...popup) : null,
  };
}

const wall = (at: Date, zone: string) => new Date(wallOf(at, zone)).toISOString().slice(0, 19);

/** The other way: only what is given is changed. */
export function toGoogle(
  event: Partial<WrittenEvent & Pick<EventRow, "free" | "remindBefore">> & { newCall?: boolean },
) {
  const { allDay, startAt, endAt, timeZone = "UTC" } = event;
  const time = (at: Date) =>
    allDay
      ? // Written out, so changing whole days into hours leaves nothing behind.
        { date: at.toISOString().slice(0, 10), dateTime: null, timeZone: null }
      : { dateTime: wall(at, timeZone), timeZone, date: null };
  return {
    ...(event.title !== undefined && { summary: event.title }),
    ...(event.description !== undefined && { description: event.description }),
    ...(event.place !== undefined && { location: event.place }),
    ...(startAt && endAt && { start: time(startAt), end: time(endAt) }),
    ...(event.rules && { recurrence: event.rules }),
    ...(event.status && { status: event.status }),
    ...(event.free !== undefined && { transparency: event.free ? "transparent" : "opaque" }),
    ...(event.remindBefore !== undefined && {
      reminders:
        event.remindBefore === null
          ? { useDefault: true }
          : {
              useDefault: false,
              overrides: event.remindBefore
                ? [{ method: "popup", minutes: event.remindBefore }]
                : [],
            },
    }),
    ...(event.guests && { attendees: event.guests.map(attendee) }),
    ...(event.newCall && {
      conferenceData: {
        createRequest: {
          requestId: crypto.randomUUID(),
          conferenceSolutionKey: { type: "hangoutsMeet" },
        },
      },
    }),
  };
}
export const attendee = (g: Guest) => ({
  email: g.address,
  ...(g.name && { displayName: g.name }),
  ...(g.optional && { optional: true }),
  ...(g.note && { comment: g.note }),
  responseStatus: inGoogle[g.answer],
});

export const importable = (event: WrittenEvent) => ({
  ...toGoogle(event),
  iCalUID: event.uid,
  sequence: event.sequence,
  ...(event.organizer && {
    organizer: { email: event.organizer.address, displayName: event.organizer.name },
  }),
});

const YEAR = 365 * 86_400_000;

/** Brings one calendar up to date. Google forgets old bookmarks, and then everything is read anew. */
export async function syncCalendar(
  db: Db,
  client: GoogleCalendar,
  target: typeof calendar.$inferSelect,
  now = new Date(),
) {
  const from = target.syncToken
    ? { syncToken: target.syncToken }
    : { timeMin: new Date(now.getTime() - YEAR) };
  const seen: string[] = [];
  /** Times that differ from their series. They need the series, which may come after them. */
  const changed: GoogleEvent[] = [];
  let page: string | undefined;
  for (;;) {
    let answer: Awaited<ReturnType<GoogleCalendar["changes"]>>;
    try {
      answer = await client.changes(target.externalId, from, page);
    } catch (error) {
      if (!(error instanceof CalendarProblem && error.kind === "restart" && target.syncToken))
        throw error;
      await db.update(calendar).set({ syncToken: null }).where(eq(calendar.id, target.id));
      return syncCalendar(db, client, { ...target, syncToken: null }, now);
    }
    for (const event of answer.items ?? []) {
      seen.push(event.id);
      if (event.recurringEventId) changed.push(event);
      else if (event.status === "cancelled") {
        // Something deleted often comes with nothing but its ID.
        const [gone] = await db
          .delete(calendarEvent)
          .where(
            and(eq(calendarEvent.calendarId, target.id), eq(calendarEvent.externalId, event.id)),
          )
          .returning({ uid: calendarEvent.uid, original: calendarEvent.original });
        if (gone && !gone.original)
          await db
            .delete(calendarEvent)
            .where(and(eq(calendarEvent.calendarId, target.id), eq(calendarEvent.uid, gone.uid)));
      } else {
        const row = fromGoogle(event, target);
        if (row) await saveEvents(db, [row]);
      }
    }
    if (answer.nextPageToken) {
      page = answer.nextPageToken;
      continue;
    }
    for (const event of changed) {
      const row = fromGoogle(event, target);
      const whole = row && (await withSeries(db, row, event));
      if (whole?.uid) await saveEvents(db, [whole]);
    }
    // After reading everything, whatever was not there any more has been deleted meanwhile.
    if (!target.syncToken)
      await db
        .delete(calendarEvent)
        .where(
          and(
            eq(calendarEvent.calendarId, target.id),
            isNotNull(calendarEvent.externalId),
            seen.length ? notInArray(calendarEvent.externalId, seen) : undefined,
          ),
        );
    if (answer.nextSyncToken)
      await db
        .update(calendar)
        .set({ syncToken: answer.nextSyncToken })
        .where(eq(calendar.id, target.id));
    return seen.length;
  }
}

/** A time that was cancelled comes without a title or a length, so those are taken from its series. */
async function withSeries(db: Db, row: NewEvent, event: GoogleEvent): Promise<NewEvent> {
  if (event.status !== "cancelled" || !event.recurringEventId) return row;
  const [series] = await db
    .select()
    .from(calendarEvent)
    .where(
      and(
        eq(calendarEvent.calendarId, row.calendarId),
        eq(calendarEvent.externalId, event.recurringEventId),
      ),
    );
  const lasts = series ? series.endAt.getTime() - series.startAt.getTime() : 0;
  return {
    ...row,
    uid: series?.uid ?? row.uid,
    title: series?.title ?? row.title,
    endAt: new Date(row.startAt.getTime() + lasts),
  };
}
