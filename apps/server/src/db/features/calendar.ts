import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { at, createdAt, id, updatedAt } from "../columns";
import { account, message, type Person, thread, user } from "../schema";

/** What someone said to an invitation. "none" means they were asked and have not said. */
export type EventAnswer = "yes" | "no" | "maybe" | "none";
export type Guest = Person & {
  answer: EventAnswer;
  optional?: boolean;
  note?: string;
  /** When they said it, so an older answer never undoes a newer one. */
  at?: string;
  /** The person whose calendar this is. */
  self?: boolean;
};
/** A part of an email that calendars read: an invitation, an answer or a cancellation. */
export type CalendarPart = { method: "REQUEST" | "REPLY" | "CANCEL" | "COUNTER"; ics: string };

/** Where calendars come from: a Google account, a private address to read, or kept here. */
export const calendarSource = pgTable(
  "calendar_source",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"google" | "feed" | "here">().notNull(),
    /** For Google: the sign-in that holds the tokens. */
    accountId: text("account_id").references(() => account.id, { onDelete: "set null" }),
    /** The Google address, or the name of the place a feed comes from. */
    name: text("name").notNull(),
    /** For feeds: the address, encrypted, because whoever has it can read the calendar. */
    secret: text("secret"),
    /** reconnect: the person has to give access again. off: the API is not turned on in the console. */
    state: text("state").$type<"ready" | "reconnect" | "off">().notNull().default("ready"),
    problem: text("problem"),
    etag: text("etag"),
    /** When the list of calendars was last looked at, which changes rarely. */
    listedAt: at("listed_at"),
    nextSyncAt: at("next_sync_at"),
    claimedAt: at("claimed_at"),
    failures: integer("failures").notNull().default(0),
    syncedAt: at("synced_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("calendar_source_user_idx").on(t.userId),
    uniqueIndex("calendar_source_account_idx").on(t.userId, t.accountId),
    index("calendar_source_sync_idx").on(t.nextSyncAt),
  ],
);

export const calendar = pgTable(
  "calendar",
  {
    id: id(),
    sourceId: text("source_id")
      .notNull()
      .references(() => calendarSource.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    color: text("color").notNull().default("sky"),
    timeZone: text("time_zone").notNull().default("UTC"),
    canWrite: boolean("can_write").notNull().default(false),
    /** The one that belongs to the address itself, where invitations go. */
    main: boolean("main").notNull().default(false),
    shown: boolean("shown").notNull().default(true),
    /** Its events make the person busy. */
    busy: boolean("busy").notNull().default(true),
    /** Google's bookmark. Only what changed after it is fetched. */
    syncToken: text("sync_token"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("calendar_external_idx").on(t.sourceId, t.externalId),
    index("calendar_user_idx").on(t.userId),
  ],
);

/**
 * One row for a single event, for a repeating one as a whole, and for each time that differs from
 * its series. The other times of a series are worked out when they are looked at.
 */
export const calendarEvent = pgTable(
  "calendar_event",
  {
    id: id(),
    calendarId: text("calendar_id")
      .notNull()
      .references(() => calendar.id, { onDelete: "cascade" }),
    externalId: text("external_id"),
    /** The name every calendar program uses for this event. */
    uid: text("uid").notNull(),
    /** For one changed time of a series: when it was planned, as a time or a day. */
    original: text("original").notNull().default(""),
    sequence: integer("sequence").notNull().default(0),
    status: text("status")
      .$type<"confirmed" | "tentative" | "cancelled">()
      .notNull()
      .default("confirmed"),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    place: text("place").notNull().default(""),
    /** The video call. */
    link: text("link"),
    /** Whole days have no time zone. Their start and end are kept as midnight in UTC. */
    allDay: boolean("all_day").notNull().default(false),
    startAt: at("start_at").notNull(),
    endAt: at("end_at").notNull(),
    timeZone: text("time_zone").notNull().default("UTC"),
    /** RRULE, RDATE and EXDATE lines. */
    rules: text("rules").array().notNull().default([]),
    /** After this nothing of it happens. Empty means it goes on. */
    until: at("until"),
    organizer: jsonb("organizer").$type<Person>(),
    /** The person runs this event, so changes and guests are up to them. */
    mine: boolean("mine").notNull().default(true),
    guests: jsonb("guests").$type<Guest[]>().notNull().default([]),
    /** What the person said. Empty when nobody asked. */
    answer: text("answer").$type<EventAnswer>(),
    /** On the calendar without making them busy. */
    free: boolean("free").notNull().default(false),
    /** Minutes before. Empty means what the person chose for everything. */
    remindBefore: integer("remind_before"),
    /** The conversation it came from. */
    threadId: text("thread_id").references(() => thread.id, { onDelete: "set null" }),
    /** A time kept free for an offer, until this moment. */
    offerId: text("offer_id"),
    heldUntil: at("held_until"),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("calendar_event_uid_idx").on(t.calendarId, t.uid, t.original),
    index("calendar_event_external_idx").on(t.calendarId, t.externalId),
    index("calendar_event_time_idx").on(t.calendarId, t.startAt),
    index("calendar_event_thread_idx").on(t.threadId),
  ],
);

/** What an email says to calendars. Read only while the feature is on. */
export const calendarMail = pgTable(
  "calendar_mail",
  {
    messageId: text("message_id")
      .primaryKey()
      .references(() => message.id, { onDelete: "cascade" }),
    ics: text("ics").notNull(),
    state: text("state").$type<"new" | "read" | "unreadable">().notNull().default("new"),
    method: text("method"),
    uid: text("uid"),
    original: text("original").notNull().default(""),
    sequence: integer("sequence").notNull().default(0),
    /** When it was written, so an older email never undoes a newer one. */
    stamp: at("stamp"),
    answer: text("answer").$type<EventAnswer>(),
    answeredAt: at("answered_at"),
    /** Why it changed nothing: it is not from the organizer, or something newer is known. */
    ignored: text("ignored").$type<"stranger" | "old">(),
    createdAt: createdAt(),
  },
  (t) => [index("calendar_mail_uid_idx").on(t.uid), index("calendar_mail_state_idx").on(t.state)],
);

/** `text` is how the time was written, to find it back in what was sent. */
export type OfferedTime = { start: string; end: string; text: string };
export const calendarOffer = pgTable(
  "calendar_offer",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    threadId: text("thread_id").references(() => thread.id, { onDelete: "cascade" }),
    /** For new mail, which has no conversation yet. */
    draftId: text("draft_id"),
    times: jsonb("times").$type<OfferedTime[]>().notNull(),
    /** open: only written. held: sent, and the times are kept free. done: nothing left to do. */
    state: text("state").$type<"open" | "held" | "done">().notNull().default("open"),
    createdAt: createdAt(),
  },
  (t) => [
    index("calendar_offer_user_idx").on(t.userId, t.createdAt),
    index("calendar_offer_thread_idx").on(t.threadId),
  ],
);

/** Reminders that were given, so nobody hears of the same thing twice. */
export const calendarTold = pgTable(
  "calendar_told",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    at: at("at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);
