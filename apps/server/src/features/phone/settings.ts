import { z } from "zod";

const hour = z.number().int().min(0).max(23);
/** What a swipe over a conversation can do. */
export const swipes = ["done", "snooze", "trash", "star", "unread", "off"] as const;
/** What can have the free place in the bar at the bottom. */
export const barPlaces = [
  "auto",
  "calendar",
  "followups",
  "promises",
  "people",
  "team",
  "sent",
  "drafts",
  "search",
] as const;

export const phoneSettings = z.object({
  /** Which new mail is worth a notification. */
  mail: z.enum(["needs", "known", "most", "every", "off"]).default("needs"),
  notices: z.boolean().default(true),
  opened: z.enum(["off", "first", "all"]).default("first"),
  agent: z.boolean().default(true),
  followups: z.boolean().default(true),
  promises: z.boolean().default(true),
  calendar: z.boolean().default(true),
  team: z.boolean().default(true),
  health: z.boolean().default(true),
  /** One notification in the morning about the whole day. */
  overview: z.boolean().default(false),
  overviewAt: hour.default(8),

  /** Mailboxes that never notify. */
  muted: z.array(z.string()).max(50).default([]),
  /** How much can be read on a locked screen. */
  show: z.enum(["all", "sender", "nothing"]).default("all"),
  buttons: z
    .array(z.enum(["done", "snooze", "read"]))
    .max(2)
    .default(["done", "snooze"]),
  badge: z.boolean().default(true),

  quiet: z.boolean().default(false),
  quietFrom: hour.default(22),
  quietTo: hour.default(7),
  quietWeekends: z.boolean().default(false),
  /** What came in quiet hours: said once afterwards, or not at all. */
  afterQuiet: z.enum(["together", "never"]).default("together"),
  /** People who always get through. */
  always: z.array(z.email().toLowerCase()).max(100).default([]),

  swipeRight: z.enum(swipes).default("done"),
  swipeLeft: z.enum(swipes).default("snooze"),
  barPlace: z.enum(barPlaces).default("auto"),
});
export type PhoneSettings = z.infer<typeof phoneSettings>;
