import { index, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { at, createdAt, id, updatedAt } from "../columns";
import { user } from "../schema";

export type PersonField = { name: string; value: string };
/** What AI made of the mail with someone. Each open point names the conversation it comes from. */
export type AboutPerson = {
  who: string;
  open: { text: string; by: "you" | "them"; threadId: string }[];
};

/**
 * What someone wrote down about a person. Who the people are comes from the mail itself, so there is
 * a row here only once something was noted, or once addresses were joined.
 */
export const person = pgTable(
  "person",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Only when it was changed. Otherwise the name from their latest mail is used. */
    name: text("name"),
    organisation: text("organisation"),
    tags: text("tags").array().notNull().default([]),
    fields: jsonb("fields").$type<PersonField[]>().notNull().default([]),
    /** Keep in touch every so many weeks. Empty means no reminder. */
    keepWeeks: integer("keep_weeks"),
    /** The reminder rests until then. */
    quietUntil: at("quiet_until"),
    /** When the phone was last told, so it is said once and not every day. */
    remindedAt: at("reminded_at"),
    about: jsonb("about").$type<AboutPerson>(),
    aboutAt: at("about_at"),
    aboutClaimedAt: at("about_claimed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("person_user_idx").on(t.userId)],
);

/** The addresses of a person. Several mean that they were joined. */
export const personAddress = pgTable(
  "person_address",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.address] }),
    index("person_address_person_idx").on(t.personId),
  ],
);

export const personNote = pgTable(
  "person_note",
  {
    id: id(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("person_note_person_idx").on(t.personId, t.createdAt)],
);

/** Two addresses with the same name that are not the same person, so nobody is asked twice. */
export const personApart = pgTable(
  "person_apart",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** In alphabetical order. */
    one: text("one").notNull(),
    other: text("other").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.one, t.other] })],
);
