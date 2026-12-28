import { z } from "zod";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../../agent/tool";
import { fromLocal } from "../../ai/clock";
import { quote } from "../../ai/prompt";
import type { Person } from "../../db/schema";
import {
  answerEvent,
  changeEvent,
  createEvent,
  deleteEvent,
  type EventInput,
  type When,
} from "./change";
import { findEvent, type Happening, happenings } from "./events";
import { freeTimes, hasCalendar, rememberOffer } from "./free";
import { CalendarProblem } from "./google";
import { answerInvitation, waitingForAnswer } from "./invites";
import { isRule } from "./repeat";
import { addDays, DAY, dayOf, dayStart } from "./time";
import { slotText, whenText } from "./words";

/* What the agent can do with the calendar. Times are on the person's clock, like everywhere else. */

const local = z.string().describe("YYYY-MM-DDTHH:MM on the person's clock");
const dayInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Write days as YYYY-MM-DD.");
const reads = async <T>(work: Promise<T>) => {
  try {
    return await work;
  } catch (error) {
    if (error instanceof CalendarProblem) throw new ToolProblem(error.message);
    throw error;
  }
};
async function connected(c: Context) {
  if (!(await hasCalendar(c.db, c.userId)))
    throw new ToolProblem(
      "No calendar is connected. The person can add one in Settings, Features, Calendar.",
    );
}
const at = (c: Context, text: string) => {
  const date = /T\d{2}:\d{2}/.test(text) ? fromLocal(text, c.me.timeZone) : null;
  if (!date) throw new ToolProblem(`Write times as YYYY-MM-DDTHH:MM, not "${text}".`);
  return date;
};

/** An event gets a short name that also says which time of a series is meant. */
const ref = (h: Pick<Happening, "id" | "original">) =>
  h.original ? `${short(h.id)}@${h.original}` : short(h.id);
const inWords = (c: Context, h: Happening) =>
  [
    `[event:${ref(h)}] ${whenText(h, c.me.timeZone, { clock: "12", sayZone: false, alsoZone: "" }, c.now)}: ${quote(h.title)}`,
    h.place && `at ${quote(h.place)}`,
    h.guests && `${h.guests} guests`,
    h.repeats && "repeats",
    h.held && "only held for an offer",
    h.answer === "none" ? "not answered yet" : h.answer && `answered ${h.answer}`,
    h.free && "does not make them busy",
  ]
    .filter(Boolean)
    .join(", ");

/** Finds what a short name stands for, in the weeks around now. */
async function pick(c: Context, name: string) {
  const [start = "", original = ""] = name
    .replace(/^\[?event:|\]$/g, "")
    .trim()
    .split("@");
  if (start.length < 8) throw new ToolProblem("Give the event's name from read_calendar.");
  const around = await happenings(c.db, c.userId, {
    from: new Date(c.now.getTime() - 60 * DAY),
    to: new Date(c.now.getTime() + 370 * DAY),
    zone: c.me.timeZone,
    declined: true,
  });
  const found =
    around.find((h) => h.id.startsWith(start) && (!original || h.original === original)) ?? null;
  const row = found && (await findEvent(c.db, c.userId, found.id));
  if (!found || !row) throw new ToolProblem("That event was not found. Look with read_calendar.");
  return { happening: found, ...row };
}

const people = (list: string[] = []): (Person & { optional?: boolean })[] =>
  list.map((text) => {
    const address = text.match(/[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/)?.[0]?.toLowerCase();
    if (!address) throw new ToolProblem(`Guests need an email address. "${text}" has none.`);
    const name = text
      .replace(/<[^>]*>/g, "")
      .replace(/["']/g, "")
      .trim();
    return { address, name: name.includes("@") ? "" : name };
  });

const fields = {
  title: z.string().max(300).optional(),
  start: local.optional(),
  end: local.optional(),
  days: z
    .object({ first: dayInput, last: dayInput })
    .optional()
    .describe("For whole days, instead of start and end"),
  place: z.string().max(300).optional(),
  description: z.string().max(4000).optional(),
  guests: z
    .array(z.string())
    .max(100)
    .optional()
    .describe('Everyone to invite, like "Maya Chen <maya@x.com>". Left out: nobody'),
  video_link: z.boolean().optional().describe("Add a video call"),
  repeat: z
    .string()
    .optional()
    .describe('How it repeats, like "FREQ=WEEKLY;BYDAY=MO". Leave out for once'),
  busy: z.boolean().optional().describe("False when it should not take up their time"),
};
type Fields = z.infer<z.ZodObject<typeof fields>>;

function timesOf(c: Context, { start, end, days }: Fields, length: number): When | undefined {
  if (days) return { allDay: true, day: days.first, lastDay: days.last };
  if (!start) return undefined;
  const from = at(c, start);
  const to = end ? at(c, end) : new Date(from.getTime() + length * 60_000);
  if (to <= from) throw new ToolProblem("It has to end after it starts.");
  return { allDay: false, start: from, end: to };
}
function patchOf(c: Context, input: Fields, length: number): Partial<EventInput> {
  const repeat = input.repeat?.replace(/^RRULE:/, "").trim();
  if (repeat && !isRule(repeat))
    throw new ToolProblem("Write repeating like FREQ=WEEKLY;BYDAY=MO or FREQ=DAILY;COUNT=5.");
  const when = timesOf(c, input, length);
  return {
    ...(input.title !== undefined && { title: input.title }),
    ...(when && { when, timeZone: c.me.timeZone }),
    ...(input.place !== undefined && { place: input.place }),
    ...(input.description !== undefined && { description: input.description }),
    ...(input.guests && { guests: people(input.guests) }),
    ...(input.video_link !== undefined && { videoLink: input.video_link }),
    ...(repeat !== undefined && { repeat: repeat || null }),
    ...(input.busy !== undefined && { free: !input.busy }),
  };
}
const names = (list: string[]) => list.map((g) => g.replace(/\s*<.*$/, "") || g).join(", ");
const mailWay = (mail: { to: Person[] } | null) =>
  mail ? ` An email goes to ${mail.to.map((p) => p.name || p.address).join(", ")}.` : "";

const readInput = z.object({
  from: dayInput.optional().describe("First day. Leave out for today"),
  to: dayInput.optional().describe("Last day. Leave out for one week"),
  about: z.string().optional().describe("Only events with this word in them"),
});
const freeInput = z.object({
  minutes: z.number().int().min(10).max(480).optional().describe("How long it takes"),
  from: dayInput.optional(),
  to: dayInput.optional(),
  earliest: z.string().optional().describe("HH:MM, not before this"),
  latest: z.string().optional().describe("HH:MM, over by then"),
  weekdays: z.array(z.number().int().min(0).max(6)).optional().describe("0 is Sunday"),
  not: z
    .array(z.object({ start: local, end: local }))
    .max(60)
    .optional()
    .describe("Times when others cannot, each on the person's clock"),
  thread: z
    .string()
    .optional()
    .describe("The conversation these are for, to keep an eye on them until the mail is sent"),
});
const createInput = z.object({ ...fields, title: z.string().min(1).max(300) });
const changeInput = z.object({
  event: z.string().describe("Its name from read_calendar, like 1a2b3c4d"),
  which: z
    .enum(["one", "after", "all"])
    .default("one")
    .describe("For a series: only this time, this and later ones, or all"),
  ...fields,
});
const deleteInput = changeInput.pick({ event: true, which: true });
const answerInput = z.object({
  event: z.string().describe("Its name from read_calendar, or the message of the invitation"),
  answer: z.enum(["yes", "no", "maybe"]),
  note: z.string().max(500).optional().describe("A few words for the organizer"),
});

const minutes = (text: string | undefined) => {
  if (!text) return undefined;
  const [, h, m] = text.match(/^(\d{1,2}):(\d{2})$/) ?? [];
  if (!h) throw new ToolProblem("Write times of day as HH:MM.");
  return Number(h) * 60 + Number(m);
};

export const calendarTools: Toolbox = {
  read_calendar: agentTool<z.infer<typeof readInput>>({
    description:
      "Looks at the person's calendar: what is planned between two days, and which invitations wait for an answer.",
    input: readInput,
    label: ({ from, about }) =>
      about
        ? `Looking for ${about} on the calendar`
        : `Reading the calendar${from ? ` from ${from}` : ""}`,
    repeatable: true,
    run: async (c, { from, to, about }) => {
      await connected(c);
      const zone = c.me.timeZone;
      const first = from ?? dayOf(c.now, zone);
      const last = to ?? addDays(first, 7);
      const list = (
        await happenings(c.db, c.userId, {
          from: dayStart(first, zone),
          to: dayStart(addDays(last, 1), zone),
          zone,
        })
      ).filter((h) => !about || h.title.toLowerCase().includes(about.toLowerCase()));
      const waiting = await waitingForAnswer(c.db, c.userId, c.now);
      const mail = waiting.filter((w) => w.messageId && !w.eventId);
      return [
        list.length
          ? list
              .slice(0, 120)
              .map((h) => inWords(c, h))
              .join("\n")
          : `Nothing is planned from ${first} to ${last}.`,
        mail.length &&
          `Invitations in mail that wait for an answer:\n${mail.map((w) => `[invitation:${w.messageId}] ${slotText(w.start, zone, { clock: "12", sayZone: false, alsoZone: "" }, c.now)}: ${quote(w.title)}`).join("\n")}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  }),

  find_free_times: agentTool<z.infer<typeof freeInput>>({
    description:
      "Finds times the person has free, by their calendar, working hours and rules. Give times when others cannot as not. Never guess free times without it.",
    input: freeInput,
    label: ({ minutes: length }) =>
      `Looking for ${length ? `${length} free minutes` : "free time"}`,
    repeatable: true,
    run: async (c, input) => {
      await connected(c);
      const { zone, settings, days, suggested } = await freeTimes(
        c.db,
        c.userId,
        {
          length: input.minutes,
          fromDay: input.from,
          toDay: input.to,
          earliest: minutes(input.earliest),
          latest: minutes(input.latest),
          weekdays: input.weekdays,
          not: input.not?.map((n) => ({ start: at(c, n.start), end: at(c, n.end) })),
        },
        c.now,
      );
      if (!days.length)
        return "No free time fits. Try other days, a shorter time, or ask the person whether something can move.";
      const times = suggested.map(({ start, end }) => ({
        start: start.toISOString(),
        end: end.toISOString(),
        text: slotText(start, zone, settings, c.now),
      }));
      if (input.thread) {
        const { findThreads } = await import("../../agent/tools/mail");
        const [thread] = await findThreads(c, [input.thread]);
        if (thread) await rememberOffer(c.db, c.userId, { threadId: thread.id, times });
      }
      const style = { clock: "12" as const, sayZone: false, alsoZone: "" };
      return [
        `Good ones to offer, written the way the person likes:\n${times.map((t) => `- ${t.text}`).join("\n")}`,
        `Everything that is free:\n${days
          .slice(0, 21)
          .map(
            (d) =>
              `- ${d.ranges.map((r) => whenText({ allDay: false, ...r }, zone, style, c.now)).join("; ")}`,
          )
          .join("\n")}`,
      ].join("\n\n");
    },
  }),

  create_event: agentTool<z.infer<typeof createInput>>({
    description:
      "Puts an event on the person's calendar. With guests it also invites them, and they get an email about it.",
    input: createInput,
    label: ({ title, guests }) =>
      `Planning ${title}${guests?.length ? ` with ${names(guests)}` : ""}`,
    // Something on their own calendar can be taken off again. An invitation can't.
    asks: "sending",
    quiet: async (_, { guests }) => !guests?.length,
    preview: async (c, input) => preview(c, input.title, input, input.guests ?? []),
    run: async (c, input) => {
      await connected(c);
      const { settings } = await freeTimes(c.db, c.userId, { toDay: "2000-01-01" }, c.now);
      const patch = patchOf(c, input, settings.length);
      if (!patch.when) throw new ToolProblem("Say when it starts, or on which days it is.");
      const made = await reads(
        createEvent(
          c.db,
          c.userId,
          { ...patch, title: input.title, when: patch.when },
          { tell: Boolean(input.guests?.length) },
        ),
      );
      return `It is on the calendar as [event:${short(made.id)}].${input.guests?.length ? ` ${names(input.guests)} were invited.` : ""}`;
    },
  }),

  change_event: agentTool<z.infer<typeof changeInput>>({
    description:
      "Changes an event of the person: time, title, place or guests. Give guests as the whole new list. Guests hear about it by email.",
    input: changeInput,
    label: ({ event }) => `Changing event ${event.slice(0, 8)}`,
    asks: "sending",
    quiet: async (c, input) =>
      !input.guests?.length &&
      !(await pick(c, input.event).then(
        (e) => e.event.guests.some((g) => !g.self),
        () => false,
      )),
    preview: async (c, input) => {
      const { happening, event } = await pick(c, input.event);
      return preview(
        c,
        `Change ${happening.title}`,
        input,
        input.guests ?? event.guests.map((g) => g.name || g.address),
        inWords(c, happening).replace(/^\[[^\]]*\] /, ""),
      );
    },
    run: async (c, { event: name, which, ...input }) => {
      const { happening, event } = await pick(c, name);
      const length = (happening.end.getTime() - happening.start.getTime()) / 60_000;
      const patch = patchOf(c, input, length);
      if (!Object.keys(patch).length) throw new ToolProblem("Say what should change.");
      const tell = Boolean(input.guests?.length || event.guests.some((g) => !g.self));
      const made = await reads(
        changeEvent(c.db, c.userId, happening.id, patch, {
          original: happening.original,
          scope: happening.repeats ? which : "all",
          tell,
        }),
      );
      return `Changed. It is now [event:${short(made.id)}].${tell ? " The guests were told." : ""}`;
    },
  }),

  delete_event: agentTool<z.infer<typeof deleteInput>>({
    description: "Takes an event off the person's calendar. Guests are told that it is off.",
    input: deleteInput,
    label: ({ event }) => `Removing event ${event.slice(0, 8)}`,
    asks: "sending",
    quiet: async (c, input) =>
      !(await pick(c, input.event).then(
        (e) => e.event.mine && e.event.guests.some((g) => !g.self),
        () => false,
      )),
    preview: async (c, input) => {
      const { happening, event } = await pick(c, input.event);
      return {
        title: `Cancel ${happening.title}`,
        text: inWords(c, happening).replace(/^\[[^\]]*\] /, ""),
        guests: event.guests.filter((g) => !g.self).map((g) => g.name || g.address),
      };
    },
    run: async (c, { event: name, which }) => {
      const { happening, event } = await pick(c, name);
      const tell = event.mine && event.guests.some((g) => !g.self);
      await reads(
        deleteEvent(c.db, c.userId, happening.id, {
          original: happening.original,
          scope: happening.repeats ? which : "all",
          tell,
        }),
      );
      return `Removed "${quote(happening.title)}".${tell ? " The guests were told." : ""}`;
    },
  }),

  answer_invitation: agentTool<z.infer<typeof answerInput>>({
    description: "Says yes, no or maybe to an invitation. The organizer hears about it.",
    input: answerInput,
    label: ({ answer }) => `Answering ${answer} to an invitation`,
    asks: "sending",
    preview: async (c, { event, answer, note }) => {
      const wait = (await waitingForAnswer(c.db, c.userId, c.now)).find(
        (w) => w.messageId && event.includes(w.messageId),
      );
      const about = wait
        ? `${slotText(wait.start, c.me.timeZone, { clock: "12", sayZone: false, alsoZone: "" }, c.now)}: ${wait.title}`
        : inWords(c, (await pick(c, event)).happening).replace(/^\[[^\]]*\] /, "");
      return { title: `Answer ${answer}`, text: about, note: note ?? null };
    },
    run: async (c, { event, answer, note }) => {
      const wait = (await waitingForAnswer(c.db, c.userId, c.now)).find(
        (w) => w.messageId && event.includes(w.messageId),
      );
      if (wait?.messageId) {
        const { mail } = await reads(
          answerInvitation(c.db, c.userId, wait.messageId, { answer, note }),
        );
        return `Answered ${answer} to "${quote(wait.title)}".${mailWay(mail)}`;
      }
      const { happening, event: row } = await pick(c, event);
      if (row.mine) throw new ToolProblem("That is the person's own event, not an invitation.");
      const { mail } = await reads(
        answerEvent(c.db, c.userId, happening.id, {
          answer,
          note,
          original: happening.original,
          scope: "all",
        }),
      );
      return `Answered ${answer} to "${quote(happening.title)}".${mailWay(mail)}`;
    },
  }),
};

/** What the person sees before anyone else hears of it. */
function preview(c: Context, title: string, input: Fields, guests: string[], now?: string) {
  const when = timesOf(c, input, 30);
  return {
    title,
    text: [
      now && `Now: ${now}`,
      when &&
        whenText(
          when.allDay
            ? { allDay: true, start: c.now, end: c.now, day: when.day, lastDay: when.lastDay }
            : when,
          c.me.timeZone,
          { clock: "12", sayZone: true, alsoZone: "" },
          c.now,
        ),
      input.place && `Where: ${input.place}`,
      input.repeat && `Repeats: ${input.repeat}`,
      input.description,
    ]
      .filter(Boolean)
      .join("\n"),
    guests: guests.map((g) => names([g])),
  };
}
