import { z } from "zod";

const minutes = z.number().int().min(0).max(1440);
/** The hours of one weekday, in minutes after midnight. */
const day = z
  .object({ on: z.boolean(), from: minutes, to: minutes })
  .refine((d) => d.from < d.to, "The day ends before it starts.");
const usual = { on: true, from: 9 * 60, to: 17 * 60 };
const zone = z
  .string()
  .max(60)
  .refine((value) => {
    if (!value) return true;
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "That time zone is not known.");

export const calendarSettings = z.object({
  /* How the calendar looks. */
  view: z.enum(["day", "week", "list"]).default("week"),
  weekStart: z.union([z.literal(0), z.literal(1), z.literal(6)]).default(1),
  showDeclined: z.boolean().default(false),
  /** On the calendar, and in times that are sent to others. */
  clock: z.enum(["12", "24"]).default("12"),

  /* New events. An empty calendar means the main one. */
  newIn: z.string().max(100).default(""),
  length: z.number().int().min(10).max(480).default(30),
  videoLink: z.boolean().default(true),

  /* When people may have time with them. Sunday first. */
  hours: z
    .array(day)
    .length(7)
    .default([{ ...usual, on: false }, usual, usual, usual, usual, usual, { ...usual, on: false }]),
  before: z.number().int().min(0).max(120).default(0),
  after: z.number().int().min(0).max(120).default(0),
  /** Hours from now before the first time is offered. */
  notice: z.number().int().min(0).max(168).default(4),
  ahead: z.number().int().min(1).max(60).default(14),
  /** Times start on these minutes: every 15, 30 or 60. */
  step: z.union([z.literal(15), z.literal(30), z.literal(60)]).default(30),
  /** Most meetings on one day. 0 means no limit. */
  perDay: z.number().int().min(0).max(20).default(0),
  tentativeBusy: z.boolean().default(true),

  /* Offering times. */
  offer: z.number().int().min(1).max(8).default(3),
  offerPerDay: z.number().int().min(1).max(4).default(1),
  offerIntro: z.string().max(300).default("Would one of these times work for you?"),
  offerOutro: z.string().max(300).default(""),
  offerForm: z.enum(["list", "sentence"]).default("list"),
  sayZone: z.boolean().default(true),
  /** Times are written in this zone as well, for people elsewhere. */
  alsoZone: zone.default(""),
  autopilot: z.boolean().default(true),
  hold: z.boolean().default(false),
  holdDays: z.number().int().min(1).max(14).default(3),

  /* Invitations. */
  invites: z.enum(["ask", "tentative"]).default("ask"),
  hideAnswered: z.boolean().default(false),
  doneAfterAnswer: z.boolean().default(true),

  /* Being told. */
  inToday: z.boolean().default(true),
  /** Minutes before an event. 0 means never. */
  remind: z.number().int().min(0).max(1440).default(10),
  tellAnswers: z.boolean().default(true),
  overview: z.boolean().default(false),
  overviewHour: z.number().int().min(0).max(23).default(8),

  /* How often to look for changes, in minutes. */
  googleEvery: z.number().int().min(1).max(60).default(5),
  feedEvery: z.number().int().min(15).max(1440).default(60),
});
