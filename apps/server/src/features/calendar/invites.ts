import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Db } from "../../db";
import {
  attachment,
  calendar,
  calendarEvent,
  calendarMail,
  calendarSource,
  type EventAnswer,
  mailbox,
  message,
  thread,
} from "../../db/schema";
import { gmailFor } from "../../gmail/connect";
import { findPart } from "../../gmail/parse";
import { ownedBy } from "../../mail/access";
import { getPreferences } from "../../mail/preferences";
import { updateThreads } from "../../mail/threads";
import { tell } from "../phone/tell";
import { getFeature, usersWith } from "../settings";
import { answerEvent, type Changed } from "./change";
import {
  calendarForNew,
  type EventRow,
  eventsNamed,
  happenings,
  type NewEvent,
  saveEvents,
} from "./events";
import { releaseOffers } from "./free";
import { CalendarProblem, fromGoogle, googleFor, importable } from "./google";
import { type ParsedEvent, readCalendar } from "./ics";
import { proposeTime, tellOrganizer } from "./mailing";
import type { Ways } from "./sources";
import { DAY, dayStart } from "./time";

/*
 * Invitations that come by mail. They are read here, and what they may change is checked against
 * who sent them: anyone can write a file that says it comes from someone else.
 */

type MailRow = typeof calendarMail.$inferSelect;

/** The part that counts: the event itself, or the one time it is about. */
const mainEvent = (events: ParsedEvent[]) => events.find((e) => !e.original) ?? events[0];

const BACK = 60 * DAY;

/** Fetches calendar files that came as attachments. Those are not in the text of the mail. */
export async function fetchCalendarFiles(db: Db, connect = gmailFor, now = new Date()) {
  const users = (await usersWith(db, "calendar")).map((u) => u.userId);
  if (!users.length) return false;
  const files = await db
    .select({
      messageId: message.id,
      externalId: message.externalId,
      partId: attachment.partId,
      size: attachment.size,
      box: mailbox,
    })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .leftJoin(calendarMail, eq(calendarMail.messageId, message.id))
    .where(
      and(
        inArray(mailbox.userId, users),
        eq(mailbox.provider, "gmail"),
        ne(mailbox.syncState, "reconnect"),
        isNull(calendarMail.messageId),
        gt(message.sentAt, new Date(now.getTime() - BACK)),
        or(
          inArray(attachment.mimeType, ["text/calendar", "application/ics"]),
          ilike(attachment.name, "%.ics"),
        ),
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(10);
  for (const { messageId, externalId, partId, size, box } of files) {
    let ics = "";
    if (externalId && partId && size < 1_000_000) {
      const gmail = connect(box);
      const part = findPart((await gmail.message(externalId)).payload, partId);
      const data =
        part?.body?.data ??
        (part?.body?.attachmentId &&
          (await gmail.attachment(externalId, part.body.attachmentId)).data);
      if (data) ics = Buffer.from(data, "base64url").toString("utf8").replaceAll("\u0000", "");
    }
    await db
      .insert(calendarMail)
      .values({ messageId, ics: ics.slice(0, 500_000), state: ics ? "new" : "unreadable" })
      .onConflictDoNothing();
  }
  return files.length === 10;
}

/** Reads the next invitations and answers, oldest first, and lets them take effect. */
export async function readInvitations(db: Db, ways: Ways = {}, now = new Date()) {
  const users = await usersWith(db, "calendar");
  if (!users.length) return false;
  const rows = await db
    .select({
      mail: calendarMail,
      from: message.from,
      outgoing: message.outgoing,
      sentAt: message.sentAt,
      threadId: message.threadId,
      userId: mailbox.userId,
      box: mailbox,
    })
    .from(calendarMail)
    .innerJoin(message, eq(message.id, calendarMail.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        eq(calendarMail.state, "new"),
        inArray(
          mailbox.userId,
          users.map((u) => u.userId),
        ),
      ),
    )
    .orderBy(asc(message.sentAt))
    .limit(20);
  for (const row of rows) {
    const { timeZone } = await getPreferences(db, row.userId);
    const read = readCalendar(row.mail.ics, timeZone);
    const event = read && mainEvent(read.events);
    // Claimed by its state, so it takes effect once.
    const [mine] = await db
      .update(calendarMail)
      .set(
        event
          ? {
              state: "read",
              method: read.method,
              uid: event.uid,
              original: event.original,
              sequence: event.sequence,
              stamp: event.stamp ?? row.sentAt,
            }
          : { state: "unreadable" },
      )
      .where(and(eq(calendarMail.messageId, row.mail.messageId), eq(calendarMail.state, "new")))
      .returning();
    if (!mine || !event || row.outgoing) continue;
    const sender = row.from.address.toLowerCase();
    const effect = { db, userId: row.userId, event, sender, mail: mine, now };
    if (read.method === "REPLY") await takeAnswer(effect, row.threadId);
    else if (read.method === "REQUEST" || read.method === "CANCEL") {
      await takeUpdate(effect, read.method);
      const settings = users.find((u) => u.userId === row.userId)?.settings;
      if (read.method === "REQUEST" && settings?.invites === "tentative" && event.endAt > now)
        await place(db, row.userId, event, row.box, row.threadId, "none", ways).catch((error) => {
          if (!(error instanceof CalendarProblem)) throw error;
        });
    }
  }
  return rows.length === 20;
}

type Effect = {
  db: Db;
  userId: string;
  event: ParsedEvent;
  sender: string;
  mail: MailRow;
  now: Date;
};
const ignore = (db: Db, mail: MailRow, ignored: "stranger" | "old") =>
  db.update(calendarMail).set({ ignored }).where(eq(calendarMail.messageId, mail.messageId));

/**
 * Everyone who may speak for the organizer: whoever sent the first invitation, and the organizer it
 * named. An event that never came by mail is known from the calendar only.
 */
async function speakers(db: Db, userId: string, uid: string, except: string) {
  const [first] = await db
    .select({ from: message.from, ics: calendarMail.ics })
    .from(calendarMail)
    .innerJoin(message, eq(message.id, calendarMail.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        ownedBy(db, userId, thread.mailboxId),
        eq(calendarMail.uid, uid),
        eq(calendarMail.method, "REQUEST"),
        ne(calendarMail.messageId, except),
        isNull(calendarMail.ignored),
        eq(message.outgoing, false),
      ),
    )
    .orderBy(asc(message.sentAt))
    .limit(1);
  if (first)
    return [
      first.from.address.toLowerCase(),
      mainEvent(readCalendar(first.ics)?.events ?? [])?.organizer?.address,
    ].filter(Boolean);
  return (
    (await eventsNamed(db, userId, uid))
      .flatMap((r) => r.event.organizer?.address ?? [])
      // Google gives shared calendars an address of their own, which never sends mail.
      .filter((address) => !address.endsWith("calendar.google.com"))
  );
}

/**
 * A changed or cancelled invitation. Calendars at Google are kept up to date by Google, so this is
 * for the ones that live here.
 */
async function takeUpdate({ db, userId, event, sender, mail }: Effect, method: string) {
  const known = await speakers(db, userId, event.uid, mail.messageId);
  if (known.length && !known.includes(sender)) return ignore(db, mail, "stranger");
  if (await newerMail(db, userId, mail)) return ignore(db, mail, "old");
  const rows = (await eventsNamed(db, userId, event.uid)).filter(
    (r) => r.source.kind === "here" && !r.event.mine,
  );
  const row = (rows.find((r) => r.event.original === event.original) ?? rows[0])?.event;
  if (!row) return;
  if (event.sequence < row.sequence) return ignore(db, mail, "old");
  if (method === "CANCEL") {
    const whole = !event.original;
    if (whole || row.original)
      await db
        .update(calendarEvent)
        .set({ status: "cancelled", sequence: event.sequence, updatedAt: new Date() })
        .where(
          and(
            eq(calendarEvent.calendarId, row.calendarId),
            eq(calendarEvent.uid, row.uid),
            whole ? undefined : eq(calendarEvent.original, event.original),
          ),
        );
    else
      await saveEvents(db, [
        { ...stripped(event), ...placeOf(row), status: "cancelled", rules: [], mine: false },
      ]);
    return;
  }
  const moved =
    event.startAt.getTime() !== row.startAt.getTime() ||
    event.endAt.getTime() !== row.endAt.getTime();
  const answer = moved && row.original === event.original ? "none" : (row.answer ?? "none");
  await saveEvents(db, [
    {
      ...stripped(event),
      ...placeOf(row),
      mine: false,
      answer,
      guests: event.guests.map((g) =>
        row.guests.some((s) => s.self && s.address === g.address)
          ? { ...g, self: true, answer }
          : g,
      ),
    },
  ]);
  // They have to be asked again, because what they said was about another time.
  if (moved)
    await db
      .update(calendarMail)
      .set({ answer: null, answeredAt: null })
      .where(eq(calendarMail.messageId, mail.messageId));
}
const stripped = ({ stamp: _, sentBy: __, ...event }: ParsedEvent) => event;
const placeOf = (row: EventRow) => ({ calendarId: row.calendarId, threadId: row.threadId });

/** Someone's answer to an event of this person. Only about themselves, and only the newest counts. */
async function takeAnswer({ db, userId, event, sender, mail }: Effect, threadId: string) {
  const said = event.guests.find((g) => g.address === sender);
  const rows = (await eventsNamed(db, userId, event.uid)).filter(
    (r) => r.source.kind === "here" && r.event.mine,
  );
  if (!rows.length) return;
  const found = rows.find((r) => r.event.original === event.original) ?? rows[0];
  const row = found?.event;
  const guest = row?.guests.find((g) => g.address === sender);
  if (!row || !said || !guest) return ignore(db, mail, "stranger");
  const at = (mail.stamp ?? new Date()).toISOString();
  if (event.sequence < row.sequence || (guest.at && guest.at > at)) return ignore(db, mail, "old");
  const { id: _, until: __, ...rest } = row;
  await saveEvents(db, [
    {
      ...rest,
      guests: row.guests.map((g) => (g === guest ? { ...g, answer: said.answer, at } : g)),
    },
  ]);
  const { settings } = await getFeature(db, userId, "calendar");
  if (settings.tellAnswers && said.answer !== guest.answer)
    await tell(db, userId, {
      kind: "calendar",
      title: `${guest.name || guest.address} ${{ yes: "is coming", no: "can't come", maybe: "might come", none: "has not decided" }[said.answer]}`,
      body: row.title,
      url: `/mail/done/${threadId}`,
      tag: `answer ${row.id}`,
    });
}

/** A later version of the same invitation, by its number and then by when it was written. */
async function newerMail(db: Db, userId: string, mail: MailRow) {
  const [newer] = await db
    .select({ messageId: calendarMail.messageId, threadId: message.threadId })
    .from(calendarMail)
    .innerJoin(message, eq(message.id, calendarMail.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        ownedBy(db, userId, thread.mailboxId),
        eq(message.outgoing, false),
        eq(calendarMail.uid, mail.uid ?? ""),
        eq(calendarMail.original, mail.original),
        inArray(calendarMail.method, ["REQUEST", "CANCEL"]),
        isNull(calendarMail.ignored),
        ne(calendarMail.messageId, mail.messageId),
        sql`(${calendarMail.sequence}, ${calendarMail.stamp}) > (${mail.sequence}, ${(mail.stamp ?? new Date(0)).toISOString()}::timestamptz)`,
      ),
    )
    .orderBy(desc(calendarMail.sequence), desc(calendarMail.stamp))
    .limit(1);
  return newer ?? null;
}

async function load(db: Db, userId: string, messageId: string) {
  const [row] = await db
    .select({ mail: calendarMail, message, box: mailbox, lane: thread.lane })
    .from(calendarMail)
    .innerJoin(message, eq(message.id, calendarMail.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(and(eq(calendarMail.messageId, messageId), ownedBy(db, userId, thread.mailboxId)));
  if (!row || row.mail.state === "unreadable") return null;
  const { timeZone } = await getPreferences(db, userId);
  const read = readCalendar(row.mail.ics, timeZone);
  const event = read && mainEvent(read.events);
  return event ? { ...row, event, method: read.method, zone: timeZone } : null;
}

/** The copy of an invited event on the person's calendar, if there is one. */
async function onCalendar(db: Db, userId: string, uid: string, original: string, address: string) {
  const rows = await eventsNamed(db, userId, uid);
  const about = rows.filter((r) => r.event.original === original);
  const list = about.length ? about : rows.filter((r) => !r.event.original);
  return (
    list.find((r) => r.event.guests.some((g) => g.self && g.address === address)) ?? list[0] ?? null
  );
}

/** Everything the card in a conversation shows. Null when the mail has nothing for a calendar. */
export async function invitation(db: Db, userId: string, messageId: string, now = new Date()) {
  const found = await load(db, userId, messageId);
  if (!found) return null;
  const { mail, event, method, box, zone, message: letter } = found;
  // Their own answer to someone needs no card. What it says is in the mail.
  if (letter.outgoing && method !== "REQUEST") return null;
  const address = box.address.toLowerCase();
  const copy = await onCalendar(db, userId, event.uid, event.original, address);
  const newer = letter.outgoing ? null : await newerMail(db, userId, mail);
  const start = event.allDay
    ? dayStart(event.startAt.toISOString().slice(0, 10), zone)
    : event.startAt;
  const end = event.allDay ? dayStart(event.endAt.toISOString().slice(0, 10), zone) : event.endAt;
  const mine = Boolean(copy?.event.mine) || event.organizer?.address === address;
  const over = end < now && !event.rules.length;
  const state =
    method === "REPLY"
      ? ("answer" as const)
      : method === "COUNTER"
        ? ("proposal" as const)
        : method === "CANCEL"
          ? ("cancelled" as const)
          : mail.ignored === "stranger"
            ? ("stranger" as const)
            : newer
              ? ("old" as const)
              : method !== "REQUEST"
                ? ("file" as const)
                : mine || letter.outgoing
                  ? ("own" as const)
                  : over
                    ? ("over" as const)
                    : ("open" as const);
  const answer: EventAnswer | null = copy?.event.answer ?? mail.answer;
  const near =
    ["open", "file", "proposal"].includes(state) && !over
      ? await happenings(db, userId, {
          from: new Date(start.getTime() - DAY),
          to: new Date(end.getTime() + DAY),
          zone,
          only: "shown",
        })
      : [];
  const uids = new Set((await eventsNamed(db, userId, event.uid)).map((r) => r.event.id));
  const others = near.filter((h) => !uids.has(h.id) && !h.held);
  const before = event.sequence > 0 && state !== "old" ? await earlier(db, userId, mail) : null;
  const { settings } = await getFeature(db, userId, "calendar");
  return {
    messageId,
    threadId: letter.threadId,
    state,
    stranger: mail.ignored === "stranger",
    title: event.title,
    start,
    end,
    allDay: event.allDay,
    day: event.allDay ? event.startAt.toISOString().slice(0, 10) : null,
    lastDay: event.allDay ? new Date(event.endAt.getTime() - DAY).toISOString().slice(0, 10) : null,
    timeZone: event.timeZone,
    rules: event.rules,
    onlyOne: Boolean(event.original),
    place: event.place,
    link: event.link,
    organizer: event.organizer,
    guests: (copy?.event.guests.length ? copy.event.guests : event.guests).filter(
      (g) => g.address !== address,
    ),
    from: letter.from,
    answer: answer === "none" ? null : answer,
    answeredAt: mail.answeredAt,
    /** For the answer of a guest. */
    said: method === "REPLY" ? (event.guests[0] ?? null) : null,
    eventId: copy?.event.id ?? null,
    calendar: copy?.calendar.name ?? null,
    newer: newer?.threadId ?? null,
    /** The time before it was changed. */
    before: before && before.startAt.getTime() !== event.startAt.getTime() ? before.startAt : null,
    clashes: others.filter((h) => !h.free && !h.allDay && h.start < end && h.end > start),
    around: others.filter((h) => h.start < end || !h.allDay).slice(0, 20),
    hidden: settings.hideAnswered && Boolean(answer && answer !== "none"),
  };
}
export type Invitation = NonNullable<Awaited<ReturnType<typeof invitation>>>;

/** The version just before this one, to say what changed. */
async function earlier(db: Db, userId: string, mail: MailRow) {
  const [row] = await db
    .select({ ics: calendarMail.ics })
    .from(calendarMail)
    .innerJoin(message, eq(message.id, calendarMail.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        ownedBy(db, userId, thread.mailboxId),
        eq(calendarMail.uid, mail.uid ?? ""),
        eq(calendarMail.original, mail.original),
        eq(calendarMail.method, "REQUEST"),
        isNull(calendarMail.ignored),
        sql`${calendarMail.sequence} < ${mail.sequence}`,
      ),
    )
    .orderBy(desc(calendarMail.sequence))
    .limit(1);
  return row ? (mainEvent(readCalendar(row.ics)?.events ?? []) ?? null) : null;
}

/**
 * Finds the invited event at Google when it has not come in yet, or puts a copy on a calendar.
 * With "none" it only appears there, and nobody is told anything.
 */
async function place(
  db: Db,
  userId: string,
  event: ParsedEvent,
  box: typeof mailbox.$inferSelect,
  threadId: string,
  answer: EventAnswer,
  ways: Ways,
): Promise<{ row: EventRow; here: boolean } | null> {
  const address = box.address.toLowerCase();
  const known = await onCalendar(db, userId, event.uid, event.original, address);
  if (known) return { row: known.event, here: true };
  const [own] = await db
    .select({ calendar, source: calendarSource })
    .from(calendar)
    .innerJoin(calendarSource, eq(calendarSource.id, calendar.sourceId))
    .where(
      and(
        eq(calendar.userId, userId),
        eq(calendar.main, true),
        eq(calendarSource.kind, "google"),
        eq(calendarSource.state, "ready"),
        eq(calendarSource.name, address),
      ),
    );
  if (own) {
    const google = (ways.connect ?? googleFor)(own.source);
    const there = (await google.byUid(own.calendar.externalId, event.uid)).flatMap(
      (e) => fromGoogle(e, own.calendar) ?? [],
    );
    if (there.length) {
      const rows = await saveEvents(
        db,
        there.filter((e) => e.uid).map((e) => ({ ...e, threadId })),
      );
      const row = rows.find((r) => r.original === event.original) ?? rows[0];
      if (row) return { row, here: true };
    }
  }
  const { settings } = await getFeature(db, userId, "calendar");
  const target = own ?? (await calendarForNew(db, userId, settings.newIn));
  if (!target) return null;
  const invited = event.guests.some((g) => g.address === address);
  const guests = [
    ...event.guests.filter((g) => g.address !== address),
    {
      name: box.name,
      address,
      ...(invited && event.guests.find((g) => g.address === address)),
      answer,
      self: true,
    },
  ];
  const values: NewEvent = {
    ...stripped(event),
    calendarId: target.calendar.id,
    guests,
    answer,
    mine: false,
    threadId,
  };
  let row: NewEvent = values;
  if (target.source.kind === "google") {
    const made = fromGoogle(
      await (ways.connect ?? googleFor)(target.source).import(
        target.calendar.externalId,
        importable({ ...event, guests }),
      ),
      target.calendar,
    );
    row = made ? { ...made, uid: event.uid, threadId } : values;
  }
  const [saved] = await saveEvents(db, [row]);
  return saved ? { row: saved, here: false } : null;
}

export async function answerInvitation(
  db: Db,
  userId: string,
  messageId: string,
  {
    answer,
    note = "",
    ways = {},
  }: { answer: Exclude<EventAnswer, "none">; note?: string; ways?: Ways },
): Promise<Changed & { threadId: string }> {
  const found = await load(db, userId, messageId);
  if (!found || found.message.outgoing || found.method !== "REQUEST")
    throw new CalendarProblem("gone", "There is no invitation to answer here.");
  const { mail, event, box, message: letter, lane } = found;
  if (mail.ignored === "stranger")
    throw new CalendarProblem(
      "refused",
      "This did not come from the organizer, so it can't be answered.",
    );
  if (await newerMail(db, userId, mail))
    throw new CalendarProblem(
      "refused",
      "There is a newer version of this invitation. Answer that one.",
    );
  const address = box.address.toLowerCase();
  const { threadId } = letter;
  const known = await onCalendar(db, userId, event.uid, event.original, address);
  if (known?.event.mine) throw new CalendarProblem("refused", "This is an event of your own.");
  // Saying no to something that is not on the calendar does not have to put it there.
  const put =
    known || answer !== "no" ? await place(db, userId, event, box, threadId, answer, ways) : null;
  let result: Changed;
  if (put?.here)
    result = await answerEvent(db, userId, put.row.id, {
      answer,
      note,
      original: event.original,
      scope: event.original ? "one" : "all",
      mailboxId: box.id,
      threadId,
      ways,
    });
  else
    result = {
      id: put?.row.id ?? "",
      mail: await tellOrganizer(db, userId, {
        event,
        me: { name: box.name, address },
        answer,
        note,
        mailboxId: box.id,
        threadId,
      }),
    };
  await markAnswered(db, userId, event.uid, event.original, answer);
  if (answer !== "no") await releaseOffers(db, userId, { threadId, ways });
  const { settings } = await getFeature(db, userId, "calendar");
  // Mail from a person that asks something else as well stays where it is.
  if (settings.doneAfterAnswer && lane !== "reply")
    await updateThreads(db, userId, [threadId], { status: "done" });
  return { ...result, threadId };
}

/** Every copy of the invitation shows the same answer, also when it was given on the calendar. */
export async function markAnswered(
  db: Db,
  userId: string,
  uid: string,
  original: string,
  answer: EventAnswer,
) {
  const mine = db
    .select({ id: message.id })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(ownedBy(db, userId, thread.mailboxId));
  await db
    .update(calendarMail)
    .set({ answer, answeredAt: new Date() })
    .where(
      and(
        eq(calendarMail.uid, uid),
        eq(calendarMail.original, original),
        eq(calendarMail.method, "REQUEST"),
        inArray(calendarMail.messageId, mine),
      ),
    );
}

/** Asks the organizer for another time, and keeps the planned one as a maybe until they answer. */
export async function proposeOther(
  db: Db,
  userId: string,
  messageId: string,
  { start, end, note = "", ways = {} }: { start: Date; end: Date; note?: string; ways?: Ways },
) {
  const found = await load(db, userId, messageId);
  if (!found || found.message.outgoing || found.method !== "REQUEST")
    throw new CalendarProblem("gone", "There is no invitation to answer here.");
  const { mail, event, box, message: letter } = found;
  if (mail.ignored === "stranger" || !event.organizer)
    throw new CalendarProblem("refused", "There is no organizer to ask.");
  const address = box.address.toLowerCase();
  const put = await place(db, userId, event, box, letter.threadId, "maybe", ways);
  if (put?.here && !put.row.mine)
    await answerEvent(db, userId, put.row.id, {
      answer: "maybe",
      original: event.original,
      scope: event.original ? "one" : "all",
      mailboxId: box.id,
      quiet: true,
      ways,
    });
  await markAnswered(db, userId, event.uid, event.original, "maybe");
  const sent = await proposeTime(db, userId, {
    event,
    me: { name: box.name, address },
    startAt: start,
    endAt: end,
    note,
    mailboxId: box.id,
    threadId: letter.threadId,
  });
  return { mail: sent, threadId: letter.threadId };
}

/** Puts an event from a file on the calendar, for mail that brings one without inviting anyone. */
export async function addFromFile(db: Db, userId: string, messageId: string, ways: Ways = {}) {
  const found = await load(db, userId, messageId);
  if (!found) throw new CalendarProblem("gone", "There is no event in this mail.");
  const put = await place(
    db,
    userId,
    { ...found.event, guests: [] },
    found.box,
    found.message.threadId,
    "yes",
    ways,
  );
  if (!put)
    throw new CalendarProblem(
      "refused",
      "There is no calendar to put it in. Add one in the settings of the calendar.",
    );
  return { id: put.row.id };
}

export type Waiting = {
  eventId: string | null;
  title: string;
  start: Date;
  threadId: string | null;
  messageId: string | null;
};

/** What still waits for an answer: on the calendars, and in mail that is on none of them. */
export async function waitingForAnswer(db: Db, userId: string, now = new Date()) {
  const { timeZone } = await getPreferences(db, userId);
  const soon = await happenings(db, userId, {
    from: now,
    to: new Date(now.getTime() + 90 * DAY),
    zone: timeZone,
  });
  const events = new Map<string, Waiting>();
  for (const h of soon)
    if (h.answer === "none" && !events.has(h.id))
      events.set(h.id, {
        eventId: h.id,
        title: h.title,
        start: h.start,
        threadId: h.threadId,
        messageId: null,
      });
  const mails = await db
    .select({ mail: calendarMail, threadId: message.threadId, address: mailbox.address })
    .from(calendarMail)
    .innerJoin(message, eq(message.id, calendarMail.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        eq(mailbox.userId, userId),
        eq(calendarMail.method, "REQUEST"),
        isNull(calendarMail.answer),
        isNull(calendarMail.ignored),
        eq(message.outgoing, false),
        notInArray(thread.status, ["trash", "spam"]),
        gt(message.sentAt, new Date(now.getTime() - BACK)),
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(40);
  const extra: Waiting[] = [];
  const seen = new Set<string>();
  for (const { mail, threadId, address } of mails) {
    const key = `${mail.uid} ${mail.original}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const event = mainEvent(readCalendar(mail.ics, timeZone)?.events ?? []);
    if (!event || (event.endAt < now && !event.rules.length)) continue;
    if (event.organizer?.address === address.toLowerCase()) continue;
    const copies = await eventsNamed(db, userId, event.uid, event.original);
    const copy = copies.find((c) => events.has(c.event.id));
    if (copy) {
      const known = events.get(copy.event.id);
      if (known) events.set(copy.event.id, { ...known, threadId, messageId: mail.messageId });
      continue;
    }
    if (copies.length || (await newerMail(db, userId, mail))) continue;
    extra.push({
      eventId: null,
      title: event.title,
      start: event.startAt,
      threadId,
      messageId: mail.messageId,
    });
  }
  return [...events.values(), ...extra].sort((a, b) => a.start.getTime() - b.start.getTime());
}
