import { type SQL, sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow();

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

export const EMBEDDING_DIMENSIONS = 768;

export type Person = { name: string; address: string };
export type Lane = "reply" | "waiting" | "read" | "rest";
/** A ready answer to an email. The label names the decision, the text is the full reply. */
export type Choice = { label: string; text: string };
/** What a rule may do. Nothing here can send or delete. */
export type RuleAction = { status?: "done"; lane?: Lane; starred?: true; label?: string };
export type ThreadStatus = "inbox" | "done" | "trash";

/* Sign-in. Column names follow Better Auth's schema. */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  isAnonymous: boolean("is_anonymous").default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("account_user_idx").on(t.userId)],
);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/* Mail */

export const mailbox = pgTable(
  "mailbox",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"sample" | "gmail" | "outlook">().notNull(),
    address: text("address").notNull(),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("mailbox_user_address_idx").on(t.userId, t.address)],
);

export const thread = pgTable(
  "thread",
  {
    id: id(),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    snippet: text("snippet").notNull().default(""),
    /** The other people in the thread, most recent sender first. */
    people: jsonb("people").$type<Person[]>().notNull(),
    messageCount: integer("message_count").notNull().default(1),
    lastMessageAt: at("last_message_at").notNull(),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    hasOutgoing: boolean("has_outgoing").notNull().default(false),

    status: text("status").$type<ThreadStatus>().notNull().default("inbox"),
    unread: boolean("unread").notNull().default(false),
    starred: boolean("starred").notNull().default(false),
    snoozedUntil: at("snoozed_until"),
    labels: text("labels").array().notNull().default(sql`'{}'::text[]`),

    lane: text("lane").$type<Lane>().notNull(),
    /** What this thread wants from the reader, in a few words. */
    ask: text("ask"),
    dueAt: at("due_at"),
    summary: text("summary"),
    choices: jsonb("choices").$type<Choice[]>().notNull().default([]),
    /** When autopilot last read this thread. Empty means a new message is waiting to be read. */
    preparedAt: at("prepared_at"),
    prepareClaimedAt: at("prepare_claimed_at"),
    prepareAttempts: integer("prepare_attempts").notNull().default(0),
    /** Who chose the lane. A person's choice is never overwritten. */
    sortedBy: text("sorted_by").$type<"rules" | "model" | "person">().notNull().default("rules"),
  },
  (t) => [
    index("thread_list_idx").on(t.mailboxId, t.status, t.lane, t.lastMessageAt.desc()),
    index("thread_snoozed_idx").on(t.mailboxId, t.snoozedUntil),
    index("thread_unprepared_idx").on(t.lastMessageAt).where(sql`${t.preparedAt} is null`),
  ],
);

export const message = pgTable(
  "message",
  {
    id: id(),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    from: jsonb("from").$type<Person>().notNull(),
    to: jsonb("to").$type<Person[]>().notNull(),
    cc: jsonb("cc").$type<Person[]>().notNull().default([]),
    sentAt: at("sent_at").notNull(),
    outgoing: boolean("outgoing").notNull().default(false),
    html: text("html").notNull(),
    text: text("text").notNull(),
    unsubscribeUrl: text("unsubscribe_url"),
    search: tsvector("search").generatedAlwaysAs(
      (): SQL => sql`setweight(to_tsvector('english'::regconfig, ${message.subject}), 'A') ||
        setweight(to_tsvector('simple'::regconfig, coalesce(${message.from}->>'name', '') || ' ' || coalesce(${message.from}->>'address', '')), 'A') ||
        setweight(to_tsvector('english'::regconfig, ${message.text}), 'B')`,
    ),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
  },
  (t) => [
    index("message_thread_idx").on(t.threadId, t.sentAt),
    index("message_search_idx").using("gin", t.search),
    index("message_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);

export const attachment = pgTable(
  "attachment",
  {
    id: id(),
    messageId: text("message_id")
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
  },
  (t) => [index("attachment_message_idx").on(t.messageId)],
);

/** Mail being written, waiting to go out, or already sent from here. */
export const outgoing = pgTable(
  "outgoing",
  {
    id: id(),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    threadId: text("thread_id").references(() => thread.id, { onDelete: "set null" }),
    to: jsonb("to").$type<Person[]>().notNull().default([]),
    cc: jsonb("cc").$type<Person[]>().notNull().default([]),
    bcc: jsonb("bcc").$type<Person[]>().notNull().default([]),
    subject: text("subject").notNull().default(""),
    html: text("html").notNull().default(""),
    /** The sender chose to be told about opens and link clicks. */
    track: boolean("track").notNull().default(false),
    status: text("status")
      .$type<"draft" | "queued" | "sending" | "sent" | "failed">()
      .notNull()
      .default("draft"),
    sendAt: at("send_at"),
    claimedAt: at("claimed_at"),
    error: text("error"),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("outgoing_due_idx").on(t.status, t.sendAt),
    index("outgoing_mailbox_idx").on(t.mailboxId, t.status, t.updatedAt.desc()),
  ],
);

export type TrackedLink = { url: string; clicks: number };

/**
 * Opens and clicks for one sent message. Holds counts and times only:
 * no IP addresses, devices or locations of the people who read it.
 */
export const tracking = pgTable(
  "tracking",
  {
    /** Random and unguessable, because it appears in the mail that is sent. */
    token: text("token").primaryKey(),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    messageId: text("message_id").references(() => message.id, { onDelete: "cascade" }),
    sentAt: at("sent_at").notNull().defaultNow(),
    opens: integer("opens").notNull().default(0),
    lastOpenedAt: at("last_opened_at"),
    /** A mail app fetched the images by itself, which says nothing about a person reading. */
    autoLoadedAt: at("auto_loaded_at"),
    links: jsonb("links").$type<TrackedLink[]>().notNull().default([]),
    lastClickedAt: at("last_clicked_at"),
  },
  (t) => [
    index("tracking_message_idx").on(t.messageId),
    index("tracking_mailbox_idx").on(t.mailboxId),
  ],
);

/** How autopilot works for one person. No row means the defaults. */
export const autopilot = pgTable("autopilot", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  followUpDays: integer("follow_up_days").notNull().default(3),
  /** How this person writes. Learned from sent mail until they edit it. */
  style: text("style").notNull().default(""),
  styleBy: text("style_by").$type<"model" | "person">(),
  styleAt: at("style_at"),
  /** Facts the person asked us to remember, such as "no calls before 11". */
  about: text("about").notNull().default(""),
  /** Set by the browser, so "by 5pm" means 5pm where the person is. */
  timeZone: text("time_zone").notNull().default("UTC"),
});

export const rule = pgTable(
  "rule",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    /** Set when the rule is only about a sender. Such rules need no AI model. */
    fromAddress: text("from_address"),
    action: jsonb("action").$type<RuleAction>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    uses: integer("uses").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("rule_user_idx").on(t.userId)],
);

export type Undo = Partial<
  Pick<typeof thread.$inferSelect, "status" | "lane" | "starred" | "labels">
>;

/** Everything autopilot changed without being asked, with what is needed to put it back. */
export const activity = pgTable(
  "activity",
  {
    id: id(),
    threadId: text("thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    before: jsonb("before").$type<Undo>().notNull(),
    undone: boolean("undone").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("activity_thread_idx").on(t.threadId, t.createdAt.desc())],
);
