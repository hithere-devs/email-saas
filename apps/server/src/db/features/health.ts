import { index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { at, createdAt, id } from "../columns";
import { mailbox, outgoing, user } from "../schema";

export type CheckName = "spf" | "dkim" | "dmarc" | "mx" | "blocklists";
export type CheckState = "good" | "improve" | "bad" | "unknown";
/** One thing about a domain, in plain words, with what to do about it. */
export type Check = {
  name: CheckName;
  state: CheckState;
  text: string;
  /** What to do when there is no record that can be copied. */
  todo?: string;
  /** The exact DNS record that puts it right. */
  record?: { type: "TXT" | "CNAME" | "MX"; name: string; value: string };
};

/** What the last look at the settings of a mailbox's domain found. */
export const senderCheck = pgTable("sender_check", {
  mailboxId: text("mailbox_id")
    .primaryKey()
    .references(() => mailbox.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  /** The mail service that looks after all of this, for addresses like gmail.com. */
  handledBy: text("handled_by"),
  checks: jsonb("checks").$type<Check[]>().notNull().default([]),
  checkedAt: at("checked_at").notNull(),
});

/** Automatic mail from a mailbox waits here after too many failures, until the person goes on. */
export const senderPause = pgTable("sender_pause", {
  mailboxId: text("mailbox_id")
    .primaryKey()
    .references(() => mailbox.id, { onDelete: "cascade" }),
  state: text("state").$type<"paused" | "warned" | "over">().notNull(),
  failed: integer("failed").notNull(),
  outOf: integer("out_of").notNull(),
  at: at("at").notNull(),
  /** Only mail sent after this counts for the next time. */
  overAt: at("over_at"),
});

/** People automatic mail never goes to. An address, or a whole domain written as @x.example. */
export const neverWrite = pgTable(
  "never_write",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    why: text("why").$type<"failed" | "opted_out" | "person">().notNull(),
    note: text("note"),
    /** Set when the person took it off again, so a failure from before does not put it back. */
    allowedAt: at("allowed_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("never_write_address_idx").on(t.userId, t.address)],
);

/** Planned mail that was moved to keep within the limits, and why. */
export const heldMail = pgTable(
  "held_mail",
  {
    outgoingId: text("outgoing_id")
      .primaryKey()
      .references(() => outgoing.id, { onDelete: "cascade" }),
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    why: text("why").$type<"day" | "domain" | "gap" | "paused">().notNull(),
    at: at("at").notNull(),
  },
  (t) => [index("held_mail_mailbox_idx").on(t.mailboxId)],
);
