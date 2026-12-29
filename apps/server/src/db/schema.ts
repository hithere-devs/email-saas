import type { ModelMessage } from "ai";
import { type SQL, sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";
import { at, bytes, createdAt, id, updatedAt } from "./columns";
import type { CalendarPart } from "./features/calendar";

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
/** One request to the address is enough (oneClick), or an email to this address. */
export type Unsubscribe = { oneClick: boolean; mail: string | null };
export type NoticeState = "new" | "shelf" | "gone";
/** held: from someone new, who waits to be let in. It is only held here, not at the mail service. */
export type ThreadStatus = "inbox" | "done" | "trash" | "spam" | "held";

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
    provider: text("provider").$type<"sample" | "gmail" | "outlook" | "imap">().notNull(),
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
    /** How many days of older mail are kept here. 0 means all of it. Empty: what the server says. */
    importDays: integer("import_days"),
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
    /** How its sender can be told to stop. Empty for mail from before this was noted. */
    unsubscribe: jsonb("unsubscribe").$type<Unsubscribe>(),
    /** Its headers say a program sent it, so nobody is waiting for an answer. */
    automated: boolean("automated").notNull().default(false),
    externalId: text("external_id"),
    /** The Message-ID header, which replies refer to. */
    rfcId: text("rfc_id"),
    references: text("references"),
    /** The answer that someone is away. It does not count as an answer. */
    away: boolean("away").notNull().default(false),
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
    /** Who wrote it. Drafts are private to them. Empty means the owner of the mailbox. */
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    to: jsonb("to").$type<Person[]>().notNull().default([]),
    cc: jsonb("cc").$type<Person[]>().notNull().default([]),
    bcc: jsonb("bcc").$type<Person[]>().notNull().default([]),
    subject: text("subject").notNull().default(""),
    html: text("html").notNull().default(""),
    fileIds: text("file_ids").array().notNull().default(sql`'{}'::text[]`),
    /** The task that wrote it, so a batch can be stopped and nobody gets it twice. */
    taskId: text("task_id"),
    /** The words the AI wrote, to learn from what the person changes before it leaves. */
    written: text("written"),
    /** The sender chose to be told about opens and link clicks. */
    track: boolean("track").notNull().default(false),
    /** An invitation or an answer to one, which calendar programs read. */
    calendar: jsonb("calendar").$type<CalendarPart>(),
    status: text("status")
      // held: a second person has to say yes first, see db/features/team.ts.
      .$type<"draft" | "held" | "queued" | "sending" | "sent" | "failed">()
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
> & { snoozedUntil?: string | null };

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
    /** The task of the agent that did it, so all of a task can be undone together. */
    taskId: text("task_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("activity_task_idx").on(t.taskId),
    index("activity_thread_idx").on(t.threadId, t.createdAt.desc()),
  ],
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
  /** When the agent asks before it acts. New tools and connections always ask. */
  agentAsks: text("agent_asks").$type<AgentAsks>().notNull().default("sending"),
  /** The pace for sending many: how many a day, and between which hours. */
  sendPerDay: integer("send_per_day").notNull().default(100),
  sendFromHour: integer("send_from_hour").notNull().default(9),
  sendToHour: integer("send_to_hour").notNull().default(18),
  sendWeekends: boolean("send_weekends").notNull().default(false),
  /** A second reader looks at every email of the agent before it leaves. */
  agentChecks: boolean("agent_checks").notNull().default(true),
  /** How much one task may read and write, in tokens, before it stops to ask. 0 means no limit. */
  agentTokens: integer("agent_tokens").notNull().default(2_000_000),
  /** Learns from what the person changes in texts that were written for them. */
  learnEdits: boolean("learn_edits").notNull().default(true),
});

/** Features the person can turn on and set up. No row means off, with the usual settings. */
export const feature = pgTable(
  "feature",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    on: boolean("on").notNull().default(false),
    /** Only what was changed. The rest comes from the feature's own defaults. */
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.name] })],
);

/*
 * The agent. A task belongs to the server and not to an open page: everything it knows is in these
 * tables, so it carries on after a restart and can wait for an answer as long as it takes.
 */

export type AgentAsks = "always" | "sending" | "never";
export type TaskStatus = "planned" | "ready" | "working" | "asking" | "done" | "failed" | "stopped";
export type PlanStep = { text: string; state: "todo" | "doing" | "done" };
export type Repeat = "day" | "weekday" | "week" | "month";

/** What the person allowed a task to do without asking again, with a yes to its plan. */
export type Grant = {
  /** Emails that may still leave, and to whom. */
  send: number;
  to: string[];
  /** Conversations that may still be thrown away. */
  trash: number;
};

export const agentTask = pgTable(
  "agent_task",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The mailbox in view when it was given. Empty means all of them. */
    mailboxId: text("mailbox_id").references(() => mailbox.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    status: text("status").$type<TaskStatus>().notNull().default("ready"),
    /** The conversation the way the model sees it. */
    messages: jsonb("messages").$type<ModelMessage[]>().notNull().default([]),
    plan: jsonb("plan").$type<PlanStep[]>().notNull().default([]),
    /** What the model is writing right now, so the page can show it as it comes. */
    writing: text("writing").notNull().default(""),
    error: text("error"),
    /** The last message of the person that the model has been given. */
    seen: integer("seen").notNull().default(0),
    steps: integer("steps").notNull().default(0),
    tokens: integer("tokens").notNull().default(0),
    /** What the count above was when the person last said something. The limit counts from there. */
    tokensFrom: integer("tokens_from").notNull().default(0),
    /** Sets of tools it opened. The model only sees these and the basic ones. */
    tools: text("tools").array().notNull().default(sql`'{}'::text[]`),
    /** It has read something a stranger wrote, so nothing leaves without a yes. */
    outside: boolean("outside").notNull().default(false),
    grant: jsonb("grant").$type<Grant>(),
    /** The trigger that started it. */
    triggerId: text("trigger_id"),
    /** For planned tasks: when it starts, and how often it comes back. */
    startAt: at("start_at"),
    repeat: text("repeat").$type<Repeat>(),
    claimedAt: at("claimed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("agent_task_user_idx").on(t.userId, t.updatedAt.desc()),
    index("agent_task_status_idx").on(t.status, t.startAt),
  ],
);

/** What the person sees of a task, in order: their messages, answers, and each thing it did. */
export const agentEvent = pgTable(
  "agent_event",
  {
    id: serial("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTask.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"person" | "agent" | "call" | "note">().notNull(),
    text: text("text").notNull().default(""),
    /** For what the person added: their files. */
    fileIds: text("file_ids").array().notNull().default(sql`'{}'::text[]`),
    callId: text("call_id"),
    createdAt: createdAt(),
  },
  (t) => [index("agent_event_task_idx").on(t.taskId, t.id)],
);

export type CallState = "waiting" | "ready" | "working" | "done" | "failed" | "refused";

/** One use of a tool. Saved before it runs, so nothing is done twice after a restart. */
export const agentCall = pgTable(
  "agent_call",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTask.id, { onDelete: "cascade" }),
    /** The name the model gave this call. */
    toolCallId: text("tool_call_id").notNull(),
    tool: text("tool").notNull(),
    input: jsonb("input").$type<unknown>().notNull(),
    /** In plain words, like "Searching for invoices". */
    label: text("label").notNull(),
    state: text("state").$type<CallState>().notNull().default("ready"),
    /** For calls that need a yes: what would happen. */
    preview: jsonb("preview").$type<unknown>(),
    output: text("output"),
    /** How far a long call has come, like 12 of 100. */
    progress: jsonb("progress").$type<{ done: number; total: number }>(),
    createdAt: createdAt(),
    finishedAt: at("finished_at"),
  },
  (t) => [uniqueIndex("agent_call_task_idx").on(t.taskId, t.toolCallId)],
);

export type Row = Record<string, string>;
/** Lists the agent works through. Kept outside the conversation, because 100 rows do not fit in it. */
export const agentTable = pgTable(
  "agent_table",
  {
    id: id(),
    taskId: text("task_id")
      .notNull()
      .references(() => agentTask.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    columns: text("columns").array().notNull(),
    rows: jsonb("rows").$type<Row[]>().notNull().default([]),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("agent_table_name_idx").on(t.taskId, t.name)],
);

/** Something to remember in every task. */
export const agentMemory = pgTable(
  "agent_memory",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("agent_memory_user_idx").on(t.userId)],
);

/** A way of working that was saved to be used again. */
export const agentSkill = pgTable(
  "agent_skill",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** When to use it. The agent always sees this line, and opens the rest when it fits. */
    description: text("description").notNull(),
    instructions: text("instructions").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("agent_skill_name_idx").on(t.userId, t.name)],
);

/** A tool the agent wrote and the person approved. It runs in a sandbox. */
export const agentTool = pgTable(
  "agent_tool",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    /** The inputs by name, each with a short explanation. */
    inputs: jsonb("inputs").$type<Row>().notNull().default({}),
    code: text("code").notNull(),
    /** The only web addresses it may reach. Usually none. */
    hosts: text("hosts").array().notNull().default(sql`'{}'::text[]`),
    enabled: boolean("enabled").notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("agent_tool_name_idx").on(t.userId, t.name)],
);

/** An outside service whose tools the agent may use, connected through MCP. */
export const agentConnection = pgTable(
  "agent_connection",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    /** Encrypted. Never sent to the browser or the model. */
    secret: text("secret"),
    enabled: boolean("enabled").notNull().default(true),
    /** Tools that only read, as the person marked them. Others ask first. */
    trusted: text("trusted").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("agent_connection_name_idx").on(t.userId, t.name)],
);

/* The tables of each feature live beside each other in their own files. */

export * from "./features/agent";
export * from "./features/apps";
export * from "./features/basics";
export * from "./features/calendar";
export * from "./features/documents";
export * from "./features/followups";
export * from "./features/health";
export * from "./features/people";
export * from "./features/phone";
export * from "./features/services";
export * from "./features/team";
