import { index, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import type { News } from "../../features/phone/tell";
import { at, createdAt, id } from "../columns";
import { user } from "../schema";

/** A phone or computer that agreed to show notifications. */
export const pushDevice = pgTable(
  "push_device",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Where the browser's own push service takes messages for this device. */
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    /** When something last arrived there. */
    reachedAt: at("reached_at"),
  },
  (t) => [index("push_device_user_idx").on(t.userId)],
);

/** Proves to push services that messages come from this server. Made once, the secret encrypted. */
export const pushKey = pgTable("push_key", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
});

/** What someone was told, so nothing comes twice, and what waits for quiet hours to end. */
export const pushTold = pgTable(
  "push_told",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    at: createdAt(),
    /** Set while it is held back. */
    held: jsonb("held").$type<News>(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), index("push_told_at_idx").on(t.at)],
);
