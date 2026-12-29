import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { at, createdAt, id, updatedAt } from "../columns";
import { agentTask, mailbox, outgoing, thread, user } from "../schema";

/** Something in an email that its sources do not say, or that should not leave like this. */
export type Finding = { quote: string; why: string };

/** What a second reader said about an email of the agent, for exactly these words. */
export const agentCheck = pgTable("agent_check", {
  outgoingId: text("outgoing_id")
    .primaryKey()
    .references(() => outgoing.id, { onDelete: "cascade" }),
  /** Of the address, subject and text. Changed words are read again. */
  digest: text("digest").notNull(),
  findings: jsonb("findings").$type<Finding[]>().notNull().default([]),
  /** Set when nobody could read it, so the person knows it was not checked. */
  unread: boolean("unread").notNull().default(false),
  /** How often it was sent back to be corrected. */
  rounds: integer("rounds").notNull().default(0),
  at: at("at").notNull().defaultNow(),
});

export type Made = "rule" | "memory" | "skill" | "trigger" | "task" | "draft";
/** What a task made besides changes to mail, so all of it can be taken back at once. */
export const agentMade = pgTable(
  "agent_made",
  {
    id: serial("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTask.id, { onDelete: "cascade" }),
    kind: text("kind").$type<Made>().notNull(),
    ref: text("ref").notNull(),
  },
  (t) => [uniqueIndex("agent_made_idx").on(t.taskId, t.kind, t.ref)],
);

/** A task that starts by itself when a certain email arrives. */
export const agentTrigger = pgTable(
  "agent_trigger",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Empty means all of the person's own mailboxes. */
    mailboxId: text("mailbox_id").references(() => mailbox.id, { onDelete: "cascade" }),
    /** What to do then, in the person's words. */
    task: text("task").notNull(),
    /** An address, or everyone at a place, like @acme.com. Empty means anyone. */
    fromAddress: text("from_address").notNull().default(""),
    /** Words that have to be in the subject or the text. Empty means any. */
    words: text("words").notNull().default(""),
    /** Something only a reader can tell, like "it is an invoice". */
    condition: text("condition").notNull().default(""),
    enabled: boolean("enabled").notNull().default(true),
    uses: integer("uses").notNull().default(0),
    lastAt: at("last_at"),
    /** Set when it started too often within an hour and was turned off. */
    problem: text("problem"),
    createdAt: createdAt(),
  },
  (t) => [index("agent_trigger_user_idx").on(t.userId)],
);

/** New mail that still has to be held against the triggers. */
export const agentArrival = pgTable("agent_arrival", {
  id: serial("id").primaryKey(),
  threadId: text("thread_id")
    .notNull()
    .references(() => thread.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
  claimedAt: at("claimed_at"),
  attempts: integer("attempts").notNull().default(0),
});

/** What the person changed in a text that was written for them, before they sent it. */
export const lesson = pgTable(
  "lesson",
  {
    id: id(),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    before: text("before").notNull(),
    after: text("after").notNull(),
    learned: boolean("learned").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("lesson_mailbox_idx").on(t.mailboxId, t.userId, t.learned)],
);
/** What those changes have in common, for one person writing from one mailbox. */
export const lessons = pgTable(
  "lessons",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    text: text("text").notNull().default(""),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("lessons_idx").on(t.mailboxId, t.userId)],
);
