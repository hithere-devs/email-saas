import {
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { at, createdAt, id, updatedAt } from "../columns";
import { mailbox, message, outgoing, thread, user } from "../schema";

export type Role = "read" | "answer" | "manage";
/** When someone works, on their own clock. Days count from Sunday, which is 0. */
export type Hours = { days: number[]; from: number; to: number };

/**
 * A mailbox that others may work in. What is chosen here holds for everyone who works in it, so it
 * belongs to the mailbox and not to one person.
 */
export const teamShare = pgTable("team_share", {
  mailboxId: text("mailbox_id")
    .primaryKey()
    .references(() => mailbox.id, { onDelete: "cascade" }),
  /** Only what was changed. The rest comes from the defaults in features/team/share.ts. */
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  /** Who got the last conversation that was handed out in turn. */
  lastTo: text("last_to"),
  /** Mail from before this moment is not handed out or announced by itself. */
  handSince: at("hand_since").notNull().defaultNow(),
  createdAt: createdAt(),
});

/** Who works in a shared mailbox. The owner has a row too, for their place in the turn. */
export const teamMember = pgTable(
  "team_member",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The owner's row says "own". It gives nothing by itself: the mailbox knows its owner. */
    role: text("role").$type<Role | "own">().notNull(),
    /** The name others see, and the name on their answers. Empty means the one of their account. */
    name: text("name").notNull().default(""),
    signature: text("signature").notNull().default(""),
    inCombined: boolean("in_combined").notNull().default(true),
    /** Gets conversations when they are handed out. */
    takes: boolean("takes").notNull().default(true),
    /** No row of hours means always there. */
    hours: jsonb("hours").$type<Hours>(),
    awayUntil: at("away_until"),
    joinedAt: at("joined_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.mailboxId, t.userId] }),
    index("team_member_user_idx").on(t.userId),
  ],
);

/** A link that lets one person in, once. */
export const teamInvite = pgTable(
  "team_invite",
  {
    id: id(),
    /** Only a hash of the key is kept, so a copy of the database opens nothing. */
    keyHash: text("key_hash").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    mailboxIds: text("mailbox_ids").array().notNull(),
    role: text("role").$type<Role>().notNull(),
    /** Set when only this address may use it. */
    address: text("address"),
    expiresAt: at("expires_at").notNull(),
    /** An account is being made with it right now. Runs out by itself when that fails. */
    claimedAt: at("claimed_at"),
    claimedBy: text("claimed_by"),
    usedAt: at("used_at"),
    usedBy: text("used_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("team_invite_key_idx").on(t.keyHash),
    index("team_invite_user_idx").on(t.userId),
  ],
);

/** Who has a conversation, and what was said about it by itself. Its state is the conversation's own. */
export const teamCase = pgTable(
  "team_case",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => thread.id, { onDelete: "cascade" }),
    assignedTo: text("assigned_to").references(() => user.id, { onDelete: "set null" }),
    assignedAt: at("assigned_at"),
    /** The message these were last done for, so new mail starts them over. */
    lookedAt: at("looked_at"),
    remindedAt: at("reminded_at"),
    escalatedAt: at("escalated_at"),
    updatedAt: updatedAt(),
  },
  (t) => [index("team_case_person_idx").on(t.assignedTo)],
);

/** Words between the people of a mailbox. They never leave the app. */
export const teamNote = pgTable(
  "team_note",
  {
    id: id(),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    text: text("text").notNull(),
    /** The people it names, and which of them have seen it. */
    mentions: text("mentions").array().notNull().default([]),
    seenBy: text("seen_by").array().notNull().default([]),
    editedAt: at("edited_at"),
    createdAt: createdAt(),
  },
  (t) => [index("team_note_thread_idx").on(t.threadId, t.createdAt)],
);

export type TeamDeed =
  "given" | "taken" | "released" | "state" | "answered" | "asked" | "approved" | "refused";
/** Who did what, for everyone to read back. Without a person, the app did it by itself. */
export const teamEvent = pgTable(
  "team_event",
  {
    id: serial("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    /** Kept, so the history still reads well after someone has left. */
    name: text("name").notNull().default(""),
    deed: text("deed").$type<TeamDeed>().notNull(),
    /** A few words more: who it was given to, or the new state. */
    detail: text("detail").notNull().default(""),
    messageId: text("message_id").references(() => message.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("team_event_thread_idx").on(t.threadId, t.id),
    index("team_event_message_idx").on(t.messageId),
  ],
);

/** Who has a conversation open right now. Rows count for less than a minute. */
export const teamPresence = pgTable(
  "team_presence",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    doing: text("doing").$type<"reading" | "answering">().notNull(),
    at: at("at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.userId] }), index("team_presence_at_idx").on(t.at)],
);

/** Read and starred, for each person apart from the mailbox. */
export const teamSeen = pgTable(
  "team_seen",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Mail that came in later is unread. */
    readAt: at("read_at"),
    starred: boolean("starred").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.userId] })],
);

/** Mail that waits for a second person to say yes. */
export const teamApproval = pgTable(
  "team_approval",
  {
    outgoingId: text("outgoing_id")
      .primaryKey()
      .references(() => outgoing.id, { onDelete: "cascade" }),
    state: text("state").$type<"waiting" | "approved" | "refused">().notNull().default("waiting"),
    /** When the writer wanted it to leave. Empty means as soon as there is a yes. */
    sendAt: at("send_at"),
    decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
    note: text("note").notNull().default(""),
    askedAt: at("asked_at").notNull().defaultNow(),
  },
  (t) => [index("team_approval_state_idx").on(t.state)],
);
