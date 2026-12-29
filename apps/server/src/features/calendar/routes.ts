import { and, desc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { bad, missing, router, userProcedure } from "../../api/trpc";
import type { Db } from "../../db";
import { calendarEvent, calendarMail, mailboxColors, message, thread } from "../../db/schema";
import { findMailbox, may, ownedBy } from "../../mail/access";
import { getPreferences } from "../../mail/preferences";
import { getFeature } from "../settings";
import { answerEvent, changeEvent, createEvent, deleteEvent, type EventInput } from "./change";
import { type Found, findEvent, happenings } from "./events";
import { freeTimes, hasCalendar, releaseOffers, rememberOffer, takenTimes } from "./free";
import { CALENDAR_SCOPES, CalendarProblem } from "./google";
import {
  addFromFile,
  answerInvitation,
  invitation,
  markAnswered,
  proposeOther,
  waitingForAnswer,
} from "./invites";
import { occurrences } from "./repeat";
import { ensureSample } from "./sample";
import {
  addFeed,
  addOwnCalendar,
  connectGoogleCalendar,
  listSources,
  refreshSources,
  removeSource,
  updateCalendar,
} from "./sources";
import { addDays, DAY, dayOf, dayStart, MINUTE } from "./time";
import { offerText, slotText } from "./words";

/** Problems the person can do something about are told in the words they were written in. */
const plainly = (error: unknown): never => {
  if (error instanceof CalendarProblem) throw bad(error.message);
  throw error;
};
const isOn = async (db: Db, userId: string) => (await getFeature(db, userId, "calendar")).on;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const when = z.discriminatedUnion("allDay", [
  z.object({ allDay: z.literal(false), start: z.date(), end: z.date() }),
  z.object({ allDay: z.literal(true), day, lastDay: day }),
]);
const details = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(8000),
  place: z.string().max(500),
  when,
  timeZone: z.string().max(60),
  repeat: z.string().max(300).nullable(),
  guests: z
    .array(
      z.object({ name: z.string().max(200), address: z.email(), optional: z.boolean().optional() }),
    )
    .max(200),
  free: z.boolean(),
  remindBefore: z.number().int().min(0).max(40_320).nullable(),
  videoLink: z.boolean(),
}) satisfies z.ZodType<EventInput>;
const which = z.object({
  id: z.string(),
  /** Which time of a series. */
  original: z.string().max(40).default(""),
});
const scope = z.enum(["one", "after", "all"]).default("all");
const answer = z.enum(["yes", "no", "maybe"]);

export const calendarRoutes = router({
  /** Calendars and where they come from, for the settings. */
  sources: userProcedure.query(async ({ ctx }) => {
    if (await isOn(ctx.db, ctx.user.id)) await ensureSample(ctx.db, ctx.user.id);
    return { ...(await listSources(ctx.db, ctx.user.id)), scopes: CALENDAR_SCOPES };
  }),

  connectGoogle: userProcedure.mutation(({ ctx }) =>
    connectGoogleCalendar(ctx.db, ctx.user.id).catch(plainly),
  ),
  addFeed: userProcedure
    .input(
      z.object({ url: z.string().trim().min(8).max(2000), name: z.string().max(100).optional() }),
    )
    .mutation(({ ctx, input }) => addFeed(ctx.db, ctx.user.id, input).catch(plainly)),
  addOwn: userProcedure
    .input(z.object({ name: z.string().trim().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const { id } = await addOwnCalendar(ctx.db, ctx.user.id, input.name);
      return { id };
    }),
  removeSource: userProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await removeSource(ctx.db, ctx.user.id, input.id))) throw missing("calendar");
      return { id: input.id };
    }),
  updateCalendar: userProcedure
    .input(
      z.object({
        id: z.string(),
        shown: z.boolean().optional(),
        busy: z.boolean().optional(),
        color: z.enum(mailboxColors).optional(),
      }),
    )
    .mutation(async ({ ctx, input: { id, ...patch } }) => {
      if (!Object.keys(patch).length || !(await updateCalendar(ctx.db, ctx.user.id, id, patch)))
        throw missing("calendar");
      return { id };
    }),
  refresh: userProcedure.mutation(async ({ ctx }) => {
    await refreshSources(ctx.db, ctx.user.id);
    return { ok: true };
  }),

  /** What happens between two moments, in the calendars that are shown. */
  events: userProcedure
    .input(
      z
        .object({ from: z.date(), to: z.date() })
        .refine((r) => r.to > r.from && r.to.getTime() - r.from.getTime() < 100 * DAY),
    )
    .query(async ({ ctx, input }) => {
      const { on, settings } = await getFeature(ctx.db, ctx.user.id, "calendar");
      if (!on) return [];
      await ensureSample(ctx.db, ctx.user.id);
      const { timeZone } = await getPreferences(ctx.db, ctx.user.id);
      return happenings(ctx.db, ctx.user.id, {
        ...input,
        zone: timeZone,
        only: "shown",
        declined: settings.showDeclined,
      });
    }),

  /** One event with everything about it, and the mail that belongs to it. */
  event: userProcedure.input(which).query(async ({ ctx, input }) => {
    const found = await findEvent(ctx.db, ctx.user.id, input.id);
    if (!found || found.event.status === "cancelled") throw missing("event");
    return describe(ctx.db, ctx.user.id, found, input.original);
  }),

  create: userProcedure
    .input(
      details.extend({
        calendarId: z.string().optional(),
        threadId: z.string().nullish(),
        tell: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input: { calendarId, threadId, tell, ...event } }) => {
      if (threadId && !(await answerable(ctx.db, ctx.user.id, threadId)))
        throw missing("conversation");
      return createEvent(ctx.db, ctx.user.id, event, { calendarId, threadId, tell }).catch(plainly);
    }),
  change: userProcedure
    .input(which.extend({ scope, tell: z.boolean(), patch: details.partial() }))
    .mutation(({ ctx, input: { id, patch, ...options } }) =>
      changeEvent(ctx.db, ctx.user.id, id, patch, options).catch(plainly),
    ),
  remove: userProcedure
    .input(which.extend({ scope, tell: z.boolean() }))
    .mutation(({ ctx, input: { id, ...options } }) =>
      deleteEvent(ctx.db, ctx.user.id, id, options).catch(plainly),
    ),
  answer: userProcedure
    .input(
      which.extend({
        scope: z.enum(["one", "all"]).default("all"),
        answer,
        note: z.string().max(1000).default(""),
      }),
    )
    .mutation(async ({ ctx, input: { id, ...options } }) => {
      const before = await findEvent(ctx.db, ctx.user.id, id);
      const result = await answerEvent(ctx.db, ctx.user.id, id, options).catch(plainly);
      if (before && result && options.scope === "all")
        await markAnswered(
          ctx.db,
          ctx.user.id,
          before.event.uid,
          before.event.original,
          options.answer,
        );
      return result;
    }),

  /** The invitation in a message, for the card on top of it. */
  invitation: userProcedure
    .input(z.object({ messageId: z.string() }))
    .query(async ({ ctx, input }) =>
      (await isOn(ctx.db, ctx.user.id)) ? invitation(ctx.db, ctx.user.id, input.messageId) : null,
    ),
  answerInvitation: userProcedure
    .input(z.object({ messageId: z.string(), answer, note: z.string().max(1000).default("") }))
    .mutation(({ ctx, input: { messageId, ...options } }) =>
      answerInvitation(ctx.db, ctx.user.id, messageId, options).catch(plainly),
    ),
  propose: userProcedure
    .input(
      z.object({
        messageId: z.string(),
        start: z.date(),
        end: z.date(),
        note: z.string().max(1000).default(""),
      }),
    )
    .mutation(({ ctx, input: { messageId, ...options } }) =>
      proposeOther(ctx.db, ctx.user.id, messageId, options).catch(plainly),
    ),
  addFromMail: userProcedure
    .input(z.object({ messageId: z.string() }))
    .mutation(({ ctx, input }) => addFromFile(ctx.db, ctx.user.id, input.messageId).catch(plainly)),
  waiting: userProcedure.query(async ({ ctx }) =>
    (await isOn(ctx.db, ctx.user.id)) ? waitingForAnswer(ctx.db, ctx.user.id) : [],
  ),

  /** The line in Today: what is next, and whether invitations wait. */
  next: userProcedure.query(async ({ ctx }) => {
    const { on } = await getFeature(ctx.db, ctx.user.id, "calendar");
    if (!on) return null;
    await ensureSample(ctx.db, ctx.user.id);
    const { timeZone: zone } = await getPreferences(ctx.db, ctx.user.id);
    const now = new Date();
    const today = dayOf(now, zone);
    const [list, waiting] = await Promise.all([
      happenings(ctx.db, ctx.user.id, {
        from: now,
        to: dayStart(addDays(today, 4), zone),
        zone,
        only: "shown",
      }),
      waitingForAnswer(ctx.db, ctx.user.id, now),
    ]);
    const timed = list.filter((h) => !h.allDay && !h.held && h.end > now);
    return {
      connected: await hasCalendar(ctx.db, ctx.user.id),
      next: timed[0] ?? null,
      /** How many come after it today. */
      more: timed.slice(1).filter((h) => dayOf(h.start, zone) === today).length,
      waiting: waiting.length,
      first: waiting[0] ?? null,
    };
  }),

  /** Times the person has free, to choose from. */
  free: userProcedure
    .input(
      z.object({
        length: z.number().int().min(10).max(480).optional(),
        fromDay: day.optional(),
        toDay: day.optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { zone, settings, days, suggested } = await freeTimes(ctx.db, ctx.user.id, input);
      return {
        connected: await hasCalendar(ctx.db, ctx.user.id),
        zone,
        length: input.length ?? settings.length,
        days: days.map((d) => ({ day: d.day, starts: d.slots.map((s) => s.start) })),
        suggested: suggested.map((s) => s.start),
      };
    }),
  /** Writes the chosen times the way the person likes, and remembers them to check again later. */
  offer: userProcedure
    .input(
      z.object({
        threadId: z.string().nullish(),
        draftId: z.string().nullish(),
        starts: z.array(z.date()).min(1).max(12),
        length: z.number().int().min(10).max(480),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.threadId && !(await answerable(ctx.db, ctx.user.id, input.threadId)))
        throw missing("conversation");
      const { settings } = await getFeature(ctx.db, ctx.user.id, "calendar");
      const { timeZone } = await getPreferences(ctx.db, ctx.user.id);
      const times = [...input.starts]
        .sort((a, b) => a.getTime() - b.getTime())
        .map((start) => ({
          start: start.toISOString(),
          end: new Date(start.getTime() + input.length * MINUTE).toISOString(),
          text: slotText(start, timeZone, settings),
        }));
      await rememberOffer(ctx.db, ctx.user.id, {
        threadId: input.threadId,
        draftId: input.draftId,
        times,
      });
      return {
        text: offerText(
          times.map((t) => t.text),
          timeZone,
          settings,
        ),
      };
    }),
  /** Asked right before sending: which offered times in this text are taken by now. */
  taken: userProcedure
    .input(
      z.object({
        threadId: z.string().optional(),
        draftId: z.string().optional(),
        text: z.string().max(200_000),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      (await isOn(ctx.db, ctx.user.id)) ? takenTimes(ctx.db, ctx.user.id, input) : [],
    ),
  /** Gives back the times that were kept free for an offer. */
  release: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const found = await findEvent(ctx.db, ctx.user.id, input.id);
    if (!found?.event.offerId) throw missing("held time");
    await releaseOffers(ctx.db, ctx.user.id, { offerId: found.event.offerId }).catch(plainly);
    return { id: input.id };
  }),
});

/** Someone who may answer shared mail can offer their own free times in it. */
const answerable = async (db: Db, userId: string, id: string) =>
  Boolean(
    (
      await db
        .select({ id: thread.id })
        .from(thread)
        .where(and(eq(thread.id, id), may(userId, "answer", thread.mailboxId)))
    ).length,
  );

async function describe(
  db: Db,
  userId: string,
  { event, calendar, source }: Found,
  original: string,
) {
  const { timeZone: zone } = await getPreferences(db, userId);
  let { startAt, endAt } = event;
  if (original && !event.original && event.rules.length) {
    const at = new Date(original.length === 10 ? `${original}T00:00Z` : original);
    const time = Number.isNaN(at.getTime())
      ? null
      : occurrences(event, at, new Date(at.getTime() + 1)).find((o) => o.original === original);
    if (!time) throw missing("event");
    ({ startAt, endAt } = time);
  }
  const { allDay } = event;
  const dayName = (at: Date) => at.toISOString().slice(0, 10);
  // One time of a series says how the whole of it repeats.
  const rules = event.original
    ? ((
        await db
          .select({ rules: calendarEvent.rules })
          .from(calendarEvent)
          .where(
            and(
              eq(calendarEvent.calendarId, event.calendarId),
              eq(calendarEvent.uid, event.uid),
              eq(calendarEvent.original, ""),
            ),
          )
      )[0]?.rules ?? [])
    : event.rules;
  const me = await findMailbox(db, userId);
  return {
    id: event.id,
    original: event.original || original,
    title: event.title,
    description: event.description,
    place: event.place,
    link: event.link,
    allDay,
    start: allDay ? dayStart(dayName(startAt), zone) : startAt,
    end: allDay ? dayStart(dayName(endAt), zone) : endAt,
    day: allDay ? dayName(startAt) : null,
    lastDay: allDay ? addDays(dayName(endAt), -1) : null,
    timeZone: event.timeZone,
    rules,
    status: event.status,
    free: event.free,
    held: Boolean(event.heldUntil),
    remindBefore: event.remindBefore,
    organizer: event.organizer,
    mine: event.mine,
    guests: event.guests,
    answer: event.answer,
    canWrite: calendar.canWrite,
    /** With Google, it tells the guests. Otherwise they get mail from here. */
    google: source.kind === "google",
    from: event.organizer?.address ?? me?.address ?? null,
    calendar: { id: calendar.id, name: calendar.name, color: calendar.color },
    mails: await mailsAbout(db, userId, event),
  };
}

/** Conversations about an event: its invitation first, then recent ones with the same people. */
async function mailsAbout(db: Db, userId: string, event: Found["event"]) {
  const columns = {
    id: thread.id,
    subject: thread.subject,
    people: thread.people,
    lastMessageAt: thread.lastMessageAt,
  };
  const mine = and(
    ownedBy(db, userId, thread.mailboxId),
    notInArray(thread.status, ["trash", "spam"]),
  );
  const about = await db
    .select(columns)
    .from(thread)
    .where(
      and(
        mine,
        or(
          eq(thread.id, event.threadId ?? ""),
          inArray(
            thread.id,
            db
              .select({ id: message.threadId })
              .from(message)
              .innerJoin(calendarMail, eq(calendarMail.messageId, message.id))
              .where(eq(calendarMail.uid, event.uid)),
          ),
        ),
      ),
    )
    .orderBy(desc(thread.lastMessageAt))
    .limit(3);
  const others = [event.organizer, ...event.guests.filter((g) => !g.self)]
    .flatMap((g) => g?.address ?? [])
    .slice(0, 20);
  const withPeople =
    others.length && others.length <= 8
      ? await db
          .select(columns)
          .from(thread)
          .where(
            and(
              mine,
              sql`${thread.lastMessageAt} > now() - interval '60 days'`,
              sql`exists (select 1 from jsonb_array_elements(${thread.people}) p where lower(p.value ->> 'address') in (${sql.join(
                others.map((address) => sql`${address}`),
                sql`, `,
              )}))`,
            ),
          )
          .orderBy(desc(thread.lastMessageAt))
          .limit(6)
      : [];
  const seen = new Set(about.map((t) => t.id));
  return {
    about,
    people: withPeople.filter((t) => !seen.has(t.id)).slice(0, 3),
  };
}
