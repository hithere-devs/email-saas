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
import { at, id } from "../columns";
import { mailbox } from "../schema";

/** Always encrypted: from the first byte, or after a STARTTLS that has to work. */
export type Server = { host: string; port: number; tls: "tls" | "starttls" };
export type Servers = { imap: Server; smtp: Server };

/** How a mailbox of another service is reached, and what the person chose for it. */
export const mailConnection = pgTable("mail_connection", {
  mailboxId: text("mailbox_id")
    .primaryKey()
    .references(() => mailbox.id, { onDelete: "cascade" }),
  /** What the service is called: Outlook, iCloud, Fastmail. */
  name: text("name").notNull(),
  /** Empty for Outlook, which signs in at Microsoft. */
  login: text("login").notNull().default(""),
  servers: jsonb("servers").$type<Servers>(),
  /** The password, encrypted. Never sent to the browser. */
  secret: text("secret"),
  /** Which folders come in. "chosen" goes by the folders themselves. */
  folders: text("folders").$type<"all" | "main" | "chosen">().notNull().default("all"),
  /** Where mail goes when it is marked done, as a folder there. Empty means its archive. */
  doneTo: text("done_to"),
  /** Mail thrown away here stays where it is there. */
  leaveTrash: boolean("leave_trash").notNull().default(false),
  /** Whether a copy of sent mail is put in the Sent folder from here. */
  sentCopy: text("sent_copy").$type<"auto" | "always" | "never">().notNull().default("auto"),
  /** The service was seen to put sent mail there by itself. */
  savesSent: boolean("saves_sent").notNull().default(false),
  /** Why the last look failed, in plain words. */
  problem: text("problem"),
  foldersAt: at("folders_at"),
});

export type FolderRole =
  | "inbox"
  | "sent"
  | "archive"
  | "trash"
  | "junk"
  | "drafts"
  /** Holds a copy of everything, like All Mail. */
  | "all"
  | "other"
  /** Folders inside the trash. */
  | "skip"
  /** No longer there. Kept until its mail has been accounted for. */
  | "gone";

/** The service's own bookmark for a folder. IMAP uses numbers, Outlook an address to ask again. */
export type FolderState = {
  validity?: string;
  uidNext?: number;
  modseq?: string | null;
  messages?: number;
  delta?: string;
  lookedAt?: string;
};

export const mailFolder = pgTable(
  "mail_folder",
  {
    id: id(),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    role: text("role").$type<FolderRole>().notNull().default("other"),
    watched: boolean("watched").notNull().default(true),
    state: jsonb("state").$type<FolderState>().notNull().default({}),
  },
  (t) => [uniqueIndex("mail_folder_external_idx").on(t.mailboxId, t.externalId)],
);

/**
 * Where each message lies. The rest of the app knows a message by one ID that never changes. A
 * folder knows it by a number that changes when it moves. This table connects the two, and is also
 * the list of what still has to be fetched.
 */
export const mailPlace = pgTable(
  "mail_place",
  {
    id: serial("id").primaryKey(),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    folderId: text("folder_id")
      .notNull()
      .references(() => mailFolder.id, { onDelete: "cascade" }),
    /** The number or ID in that folder. */
    uid: text("uid").notNull(),
    /** The message's external ID. */
    key: text("key").notNull(),
    unread: boolean("unread").notNull(),
    starred: boolean("starred").notNull(),
    receivedAt: at("received_at").notNull(),
    /** It was there before the mailbox was connected. */
    backlog: boolean("backlog").notNull().default(false),
    /** The message itself is saved. */
    fetched: boolean("fetched").notNull().default(false),
    failures: integer("failures").notNull().default(0),
    /** It is no longer in this folder. It may turn up in another one a moment later. */
    goneAt: at("gone_at"),
  },
  (t) => [
    uniqueIndex("mail_place_uid_idx").on(t.folderId, t.uid),
    index("mail_place_key_idx").on(t.mailboxId, t.key),
    index("mail_place_todo_idx").on(t.mailboxId, t.fetched, t.receivedAt.desc()),
  ],
);
