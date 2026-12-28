import { sql } from "drizzle-orm";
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
import { mailbox, outgoing, thread, user } from "../schema";

/** When a step applies. Apart from the first, these need mail that was tracked. */
export type FollowUpWhen = "unanswered" | "unopened" | "opened" | "clicked";
export type FollowUpStep = {
  /** Days after the one before, or after the first email. */
  days: number;
  when: FollowUpWhen;
  /** ai: from the conversation. guided: the same, with the person's instruction. fixed: their words. */
  write: "ai" | "guided" | "fixed";
  /** The instruction or the words, depending on the above. */
  text: string;
  /** Empty stays in the same conversation. Otherwise it starts a new one with this subject. */
  subject: string;
};
/** What happens when a step is due. */
export type FollowUpMode = "ask" | "draft" | "send";

/** A way of following up that can be used again and again. */
export const followUpPlan = pgTable(
  "follow_up_plan",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    steps: jsonb("steps").$type<FollowUpStep[]>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("follow_up_plan_user_idx").on(t.userId, t.createdAt)],
);

/** What the person chose for an email that has not left yet. */
export const followUpChoice = pgTable("follow_up_choice", {
  outgoingId: text("outgoing_id")
    .primaryKey()
    .references(() => outgoing.id, { onDelete: "cascade" }),
  /** Empty means no follow-ups for this one, also when others get them by themselves. */
  planId: text("plan_id").references(() => followUpPlan.id, { onDelete: "cascade" }),
  mode: text("mode").$type<FollowUpMode>(),
});

/**
 * running: waits for the next step. asking: the text is ready and the person decides.
 * drafted: it is in Drafts. queued: on its way. finished: nothing more will happen.
 */
export type FollowUpState = "running" | "asking" | "drafted" | "queued" | "finished";
export type FollowUpResult =
  "answered" | "unanswered" | "failed" | "clicked" | "done" | "stopped" | "blocked" | "replaced";

/** One plan at work on one conversation. It keeps its own copy of the steps. */
export const followUp = pgTable(
  "follow_up",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    /** Also the conversations that steps with a new subject started. */
    threadIds: text("thread_ids").array().notNull(),
    planId: text("plan_id").references(() => followUpPlan.id, { onDelete: "set null" }),
    planName: text("plan_name").notNull(),
    steps: jsonb("steps").$type<FollowUpStep[]>().notNull(),
    mode: text("mode").$type<FollowUpMode>().notNull(),
    /** Who it is about, in small letters. */
    addresses: text("addresses").array().notNull(),
    /** Started by the settings and not by a choice for this email. */
    automatic: boolean("automatic").notNull().default(false),
    /** When the first email left. An answer after this ends the plan. */
    startedAt: at("started_at").notNull(),
    /** The latest email from this side. The days are counted from it. */
    lastSentAt: at("last_sent_at").notNull(),
    /** The step that comes next, from 0. The number of steps once all are done. */
    step: integer("step").notNull().default(0),
    /** How many follow-ups really went out. */
    sent: integer("sent").notNull().default(0),
    dueAt: at("due_at"),
    state: text("state").$type<FollowUpState>().notNull().default("running"),
    result: text("result").$type<FollowUpResult>(),
    /** Something the person should know, such as why it waits longer. */
    note: text("note"),
    /** An automatic reply said they are away. Looked at once, so one reply does not count twice. */
    awayAt: at("away_at"),
    claimedAt: at("claimed_at"),
    attempts: integer("attempts").notNull().default(0),
    finishedAt: at("finished_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("follow_up_due_idx").on(t.state, t.dueAt),
    index("follow_up_user_idx").on(t.userId, t.state, t.finishedAt),
    // Two plans at once on one conversation would write twice.
    uniqueIndex("follow_up_running_idx").on(t.threadId).where(sql`${t.state} <> 'finished'`),
  ],
);

/** What was written for a step. There is one row for each step, so nothing goes out twice. */
export const followUpMail = pgTable(
  "follow_up_mail",
  {
    followUpId: text("follow_up_id")
      .notNull()
      .references(() => followUp.id, { onDelete: "cascade" }),
    step: integer("step").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    state: text("state")
      .$type<"ready" | "drafted" | "queued" | "sent" | "skipped">()
      .notNull()
      .default("ready"),
    /** The email that carries it. Chosen here first, so a repeated try is the same email. */
    outgoingId: text("outgoing_id")
      .notNull()
      .$defaultFn(() => crypto.randomUUID()),
    /** Why it needs a look, or why it was left out. */
    note: text("note"),
    at: at("at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.followUpId, t.step] }),
    uniqueIndex("follow_up_mail_outgoing_idx").on(t.outgoingId),
  ],
);
