import { type SQL, sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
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
export const mailboxColors = [
  "plum",
  "sea",
  "sun",
  "rose",
  "sky",
  "leaf",
  "clay",
  "stone",
] as const;
export type MailboxColor = (typeof mailboxColors)[number];
/** What a rule may do. Nothing here can send or delete. */
export type RuleAction = { status?: "done"; lane?: Lane; starred?: true; label?: string };
/** What a mail server reported about one recipient. Nothing means no problem was reported. */
export type Delivery = {
  address: string;
  state: "failed" | "delayed";
  /** In plain words. */
  reason: string;
  at: string;
};
export type NoticeState = "new" | "shelf" | "gone";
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

    /** What the person calls it, and its colour next to mail from other mailboxes. */
    label: text("label").notNull().default(""),
    color: text("color").$type<MailboxColor>().notNull().default("plum"),
    /** Shown together with the others when all mailboxes are in view. */
    inCombined: boolean("in_combined").notNull().default(true),

    /*
     * How autopilot works here. Kept for each mailbox and never shared, so a work tone does not
     * end up in family mail, nor personal facts in work mail.
     */
    autopilotOn: boolean("autopilot_on").notNull().default(true),
    followUpDays: integer("follow_up_days").notNull().default(3),
    /** How this person writes from here. Learned from sent mail until they edit it. */
    style: text("style").notNull().default(""),
    styleBy: text("style_by").$type<"model" | "person">(),
    styleAt: at("style_at"),
    /** Facts the person asked us to remember, such as "no calls before 11". */
    about: text("about").notNull().default(""),
    signature: text("signature").notNull().default(""),

    /** The sign-in that holds this mailbox's tokens. Empty for sample mail. */
    accountId: text("account_id").references(() => account.id, { onDelete: "set null" }),
    /**
     * importing: older mail is still coming in. ready: up to date.
     * reconnect: access was withdrawn or ran out, and the person has to sign in again.
     */
    syncState: text("sync_state")
      .$type<"importing" | "ready" | "reconnect">()
      .notNull()
      .default("ready"),
    /** Gmail's bookmark. Everything after it still has to be fetched. */
    historyId: text("history_id"),
    importStage: integer("import_stage").notNull().default(0),
    importPageToken: text("import_page_token"),
    importedThreads: integer("imported_threads").notNull().default(0),
    nextSyncAt: at("next_sync_at"),
    syncClaimedAt: at("sync_claimed_at"),
    syncFailures: integer("sync_failures").notNull().default(0),
    syncedAt: at("synced_at"),
    /** Marking mail done files it at the mail service too. Otherwise it stays in the inbox there. */
    archiveOnDone: boolean("archive_on_done").notNull().default(false),
  },
  (t) => [
    index("mailbox_sync_idx").on(t.nextSyncAt),
    uniqueIndex("mailbox_user_address_idx").on(t.userId, t.address),
  ],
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

    /** One line about something that matters without needing an answer, like a failed payment. */
    notice: text("notice"),
    noticeUntil: at("notice_until"),
    /** new: at the top of Today. shelf: put aside by the person. gone: removed. */
    noticeState: text("notice_state").$type<NoticeState>(),

    /** The conversation's ID at the mail service. Empty for sample mail. */
    externalId: text("external_id"),
    /**
     * What the mail service last said, or was last told. When these differ from the values above,
     * a change made here still has to be sent there.
     */
    remoteStatus: text("remote_status").$type<ThreadStatus>(),
    remoteUnread: boolean("remote_unread"),
    remoteStarred: boolean("remote_starred"),
    /**
     * Marked done while the mailbox was set to archive, so the mail service still has to be told.
     * Kept per conversation, so changing that setting never archives what was finished before.
     */
    toArchive: boolean("to_archive").notNull().default(false),
    /** Who chose the lane. A person's choice is never overwritten. */
    sortedBy: text("sorted_by").$type<"rules" | "model" | "person">().notNull().default("rules"),
  },
  (t) => [
    index("thread_list_idx").on(t.mailboxId, t.status, t.lane, t.lastMessageAt.desc()),
    uniqueIndex("thread_external_idx").on(t.mailboxId, t.externalId),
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
    /** Its headers say a program sent it, so nobody is waiting for an answer. */
    automated: boolean("automated").notNull().default(false),
    externalId: text("external_id"),
    /** The Message-ID header, which replies refer to. */
    rfcId: text("rfc_id"),
    references: text("references"),
    /** Gmail's labels on this message. The state of a thread is worked out from these. */
    remoteLabels: text("remote_labels").array().notNull().default(sql`'{}'::text[]`),
    /** For sent mail: who did not get it, and why. */
    delivery: jsonb("delivery").$type<Delivery[]>().notNull().default([]),
    search: tsvector("search").generatedAlwaysAs(
      (): SQL => sql`setweight(to_tsvector('english'::regconfig, ${message.subject}), 'A') ||
        setweight(to_tsvector('simple'::regconfig, coalesce(${message.from}->>'name', '') || ' ' || coalesce(${message.from}->>'address', '')), 'A') ||
        setweight(to_tsvector('english'::regconfig, ${message.text}), 'B')`,
    ),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
  },
  (t) => [
    uniqueIndex("message_external_idx").on(t.threadId, t.externalId),
    index("message_external_only_idx").on(t.externalId),
    index("message_thread_idx").on(t.threadId, t.sentAt),
    index("message_search_idx").using("gin", t.search),
    index("message_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);

const bytes = customType<{ data: Buffer; driverData: Uint8Array | string }>({
  dataType: () => "bytea",
  fromDriver: (value) =>
    typeof value === "string" ? Buffer.from(value.replace(/^\\x/, ""), "hex") : Buffer.from(value),
});

/** Files people add to mail they send. Ones that never left are removed after two days. */
export const file = pgTable(
  "file",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    data: bytes("data").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("file_user_idx").on(t.userId, t.createdAt)],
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
    /** Where the file sits inside the message at the mail service. */
    partId: text("part_id"),
    /** Set for files sent from here, which are kept in this database. */
    fileId: text("file_id").references(() => file.id, { onDelete: "set null" }),
    /** Set for pictures placed inside the text. */
    contentId: text("content_id"),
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
    fileIds: text("file_ids").array().notNull().default(sql`'{}'::text[]`),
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

/** Each open and click, so the history of a message can be shown. Only times are kept. */
export const trackingEvent = pgTable(
  "tracking_event",
  {
    id: serial("id").primaryKey(),
    token: text("token")
      .notNull()
      .references(() => tracking.token, { onDelete: "cascade" }),
    kind: text("kind").$type<"open" | "click">().notNull(),
    /** Which link, for clicks. */
    link: integer("link"),
    at: at("at").notNull(),
  },
  (t) => [index("tracking_event_token_idx").on(t.token, t.at)],
);

/** How far the tracking relay has been read. One row for each relay address. */
export const relay = pgTable("relay", {
  url: text("url").primaryKey(),
  cursor: text("cursor").notNull().default(""),
  readAt: at("read_at"),
  /** Set while it does not answer, for the person to see. */
  problem: text("problem"),
});

export const rule = pgTable(
  "rule",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The one mailbox it is for. Empty means all of them. */
    mailboxId: text("mailbox_id").references(() => mailbox.id, { onDelete: "cascade" }),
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
  Pick<typeof thread.$inferSelect, "status" | "unread" | "lane" | "starred" | "labels">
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

/** Choices that hold for the whole account. No row means the defaults. */
export const preferences = pgTable("preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** How long mail waits before it leaves, so it can be taken back. */
  undoSeconds: integer("undo_seconds").$type<0 | 10 | 30 | 60>().notNull().default(10),
  defaultMailboxId: text("default_mailbox_id").references(() => mailbox.id, {
    onDelete: "set null",
  }),
  trackByDefault: boolean("track_by_default").notNull().default(false),
  /** Says so in the app when someone opens or clicks. */
  tellOpens: boolean("tell_opens").notNull().default(true),
  remoteImages: text("remote_images").$type<"ask" | "always">().notNull().default("ask"),
  afterFinish: text("after_finish").$type<"next" | "list">().notNull().default("next"),
  /** Set by the browser, so "by 5pm" means 5pm where the person is. */
  timeZone: text("time_zone").notNull().default("UTC"),
});
