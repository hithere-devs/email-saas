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
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { at, createdAt, id } from "../columns";
import { attachment, file, user } from "../schema";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * What was found inside a file: one in someone's mail, or one a person added themselves. The file
 * itself stays where it is. Only its words are kept, for as long as the person chose.
 */
export const document = pgTable(
  "document",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** One of these two says which file it is. */
    attachmentId: text("attachment_id").references(() => attachment.id, { onDelete: "cascade" }),
    fileId: text("file_id").references(() => file.id, { onDelete: "cascade" }),
    /** forgotten: its words were removed after the time the person chose. */
    state: text("state").$type<"reading" | "ready" | "failed" | "forgotten">().notNull(),
    /** Who wanted it. What is read by itself counts towards the most for a day. */
    askedBy: text("asked_by").$type<"person" | "arrival">().notNull(),
    kind: text("kind"),
    /** How many pages, slides or sheets the file has. */
    total: integer("total").notNull().default(0),
    /** Part of it was left out, because it is larger than the limits. */
    cut: boolean("cut").notNull().default(false),
    note: text("note"),
    /** Why it could not be read, in plain words. */
    problem: text("problem"),
    claimedAt: at("claimed_at"),
    /** Set when the mail service did not hand it over, so it is tried again after this moment. */
    retryAt: at("retry_at"),
    attempts: integer("attempts").notNull().default(0),
    readAt: at("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("document_attachment_idx").on(t.attachmentId, t.userId),
    uniqueIndex("document_file_idx").on(t.fileId, t.userId),
    index("document_user_idx").on(t.userId, t.askedBy, t.createdAt),
  ],
);

/** The parts of a file: pages, slides, or pieces of a sheet or of a long text. */
export const documentPart = pgTable(
  "document_part",
  {
    id: serial("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => document.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    /** "Page 3", "Slide 2", or the name of the sheet. */
    name: text("name").notNull(),
    text: text("text").notNull(),
    /** The cells, for sheets. */
    rows: jsonb("rows").$type<string[][]>(),
    /** The number of the first of these rows. */
    first: integer("first"),
    search: tsvector("search").generatedAlwaysAs(
      // Names and numbers are kept as they are, and words also match in their other forms.
      (): SQL =>
        sql`to_tsvector('english'::regconfig, left(${documentPart.text}, 200000)) || to_tsvector('simple'::regconfig, left(${documentPart.text}, 200000))`,
    ),
  },
  (t) => [
    uniqueIndex("document_part_idx").on(t.documentId, t.position),
    index("document_part_search_idx").using("gin", t.search),
  ],
);
