import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { at, createdAt, id, updatedAt } from "../columns";
import { mailbox, thread, user } from "../schema";

/** A text to use again and again. */
export const savedText = pgTable(
  "saved_text",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    subject: text("subject").notNull().default(""),
    html: text("html").notNull(),
    uses: integer("uses").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("saved_text_name_idx").on(t.userId, t.name)],
);

/** What the person decided about a sender: let in, or kept out. */
export const senderChoice = pgTable(
  "sender_choice",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Small letters. An address, or everyone at a place, like @acme.com. */
    who: text("who").notNull(),
    name: text("name").notNull().default(""),
    allowed: boolean("allowed").notNull(),
    /** Where mail of someone who is kept out goes. */
    to: text("to").$type<"trash" | "spam" | "done">().notNull().default("trash"),
    uses: integer("uses").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("sender_choice_who_idx").on(t.userId, t.who)],
);

/** Who already got the answer that someone is away. */
export const awayTold = pgTable(
  "away_told",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    at: at("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.mailboxId, t.address] })],
);
/** New mail that may get such an answer. */
export const awayWaiting = pgTable("away_waiting", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => thread.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
  attempts: integer("attempts").notNull().default(0),
});

/** Newsletters the person left, and how it went. */
export const leftList = pgTable(
  "left_list",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    name: text("name").notNull().default(""),
    /** waiting: still to be asked. asked: they were told. page: only their web page can do it. */
    state: text("state").$type<"waiting" | "asked" | "page" | "failed">().notNull(),
    /** The page to open by hand. */
    url: text("url"),
    /** Mail of theirs that still came afterwards. */
    since: integer("since").notNull().default(0),
    at: at("at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("left_list_idx").on(t.mailboxId, t.address),
    index("left_list_user_idx").on(t.userId),
  ],
);

/** Something someone said they would do, found in an email. */
export const promise = pgTable(
  "promise",
  {
    id: id(),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    /** Whether the owner of the mailbox promised it, or someone else promised it to them. */
    mine: boolean("mine").notNull(),
    name: text("name").notNull().default(""),
    address: text("address").notNull().default(""),
    what: text("what").notNull(),
    /** The words in the email. */
    quote: text("quote").notNull().default(""),
    dueAt: at("due_at"),
    state: text("state").$type<"open" | "kept" | "dropped">().notNull().default("open"),
    /** Who closed it, so a new reading never opens what the person closed. */
    closedBy: text("closed_by").$type<"person" | "model">(),
    saidAt: at("said_at").notNull(),
    /** The person was reminded of it. */
    remindedAt: at("reminded_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("promise_thread_idx").on(t.threadId),
    index("promise_due_idx").on(t.state, t.dueAt),
  ],
);
/** How far each conversation was read for promises. */
export const promiseRead = pgTable("promise_read", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => thread.id, { onDelete: "cascade" }),
  readTo: at("read_to").notNull(),
  claimedAt: at("claimed_at"),
  attempts: integer("attempts").notNull().default(0),
});
