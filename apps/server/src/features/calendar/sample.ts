import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { calendar, calendarSource, calendarTold, mailbox, thread } from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import { receiveMail } from "../../mail/receive";
import { getFeature } from "../settings";
import { type NewEvent, saveEvents } from "./events";
import { freeTimes, rememberOffer } from "./free";
import { writeCalendar } from "./ics";
import { addDays, dayOf, onDay, weekday } from "./time";
import { slotText } from "./words";

/* A made-up week for the sample mailbox. Every name and address is invented. */

export const SAMPLE = "sample calendar";
const p = (name: string, address: string) => ({ name, address });
const maya = p("Maya Chen", "maya@northwind.example");
const omar = p("Omar Haddad", "omar@northwind.example");
const priya = p("Priya Nair", "priya@papercrane.example");
const tomas = p("Tomas Lindqvist", "tomas@fjordworks.example");
const ines = p("Ines Duarte", "ines@fjordworks.example");
const nadia = p("Nadia Rahman", "nadia@kitework.example");
const paragraphs = (...lines: string[]) => lines.map((line) => `<p>${line}</p>`).join("");

const making = new Map<string, Promise<void>>();
/**
 * Gives a sample mailbox its calendar, the first time the calendar is looked at. Several questions
 * arrive at once then, and all of them wait until it is complete.
 */
export function ensureSample(db: Db, userId: string, now = new Date()) {
  const busy = making.get(userId) ?? make(db, userId, now).finally(() => making.delete(userId));
  making.set(userId, busy);
  return busy;
}

async function make(db: Db, userId: string, now: Date) {
  const [box] = await db
    .select()
    .from(mailbox)
    .where(and(eq(mailbox.userId, userId), eq(mailbox.provider, "sample")))
    .orderBy(mailbox.createdAt)
    .limit(1);
  if (!box) return;
  const made = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${SAMPLE} ${userId}`}))`);
    const [once] = await tx
      .insert(calendarTold)
      .values({ userId, key: SAMPLE })
      .onConflictDoNothing()
      .returning();
    if (!once) return null;
    const [source] = await tx
      .insert(calendarSource)
      .values({ userId, kind: "here", name: "Sample calendar", syncedAt: now })
      .returning();
    if (!source) return null;
    const base = { sourceId: source.id, userId, canWrite: true };
    const [work] = await tx
      .insert(calendar)
      .values({ ...base, externalId: "work", name: "Work", color: "plum", main: true })
      .returning();
    const [home] = await tx
      .insert(calendar)
      .values({ ...base, externalId: "home", name: "Home", color: "sea" })
      .returning();
    return work && home ? { work, home } : null;
  });
  if (!made) return;
  const { timeZone: zone } = await getPreferences(db, userId);
  const today = dayOf(now, zone);
  /** The nth working day from today, so the week looks lived in whenever it is opened. */
  const working = (n: number) => {
    let day = today;
    for (let left = n; left > 0; ) {
      day = addDays(day, 1);
      if (![0, 6].includes(weekday(day))) left--;
    }
    return day;
  };
  const me = { name: box.name, address: box.address };
  const event = (
    into: string,
    title: string,
    day: string,
    from: number,
    to: number,
    more: Partial<NewEvent> = {},
  ): NewEvent => ({
    calendarId: into,
    uid: `${crypto.randomUUID()}@sample`,
    title,
    startAt: onDay(day, from * 60, zone),
    endAt: onDay(day, to * 60, zone),
    timeZone: zone,
    ...more,
  });
  const guest = (person: typeof maya, answer: "yes" | "no" | "maybe" | "none" = "yes") => ({
    ...person,
    answer,
  });
  let monday = addDays(today, -7);
  while (weekday(monday) !== 1) monday = addDays(monday, 1);
  await saveEvents(db, [
    event(made.work.id, "Team check-in", monday, 9.5, 9.75, {
      rules: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
      link: "https://meet.google.com/sam-ple-day",
      organizer: me,
      guests: [guest(omar), guest(maya)],
    }),
    event(made.work.id, "Launch plan review", working(1), 14, 15, {
      place: "Room 4",
      organizer: me,
      guests: [guest(maya), guest(omar, "maybe")],
      description: "Budget, date and what legal still needs.",
    }),
    event(made.work.id, "Design review", working(2), 10, 11.5, {
      organizer: priya,
      mine: false,
      answer: "yes",
      guests: [{ ...me, answer: "yes", self: true }, guest(ines)],
    }),
    event(made.work.id, "Quarter numbers", working(4), 11, 12, { place: "Quiet room" }),
    event(made.work.id, "One to one with Omar", working(3), 16, 16.5, {
      rules: ["RRULE:FREQ=WEEKLY;INTERVAL=2"],
      organizer: me,
      guests: [guest(omar)],
    }),
    event(made.home.id, "Dentist", working(3), 8.5, 9.25, { place: "14 Mill Lane" }),
    event(made.home.id, "Lunch with Leela", working(5), 12.5, 14),
    event(made.home.id, "Swimming", addDays(monday, 1), 18.5, 19.5, {
      rules: ["RRULE:FREQ=WEEKLY;BYDAY=TU,TH"],
      free: true,
    }),
    {
      calendarId: made.home.id,
      uid: `${crypto.randomUUID()}@sample`,
      title: "Lisbon",
      allDay: true,
      startAt: new Date(`${addDays(today, 12)}T00:00Z`),
      endAt: new Date(`${addDays(today, 16)}T00:00Z`),
    },
  ]);

  const start = onDay(working(2), 11 * 60, zone);
  await receiveMail(db, box.id, {
    subject: "Invitation: Workshop planning",
    from: tomas,
    to: [me],
    sentAt: new Date(now.getTime() - 40 * 60_000),
    automated: true,
    html: paragraphs(
      "You are invited to Workshop planning.",
      "We need an hour to agree on the agenda and who brings what. Ines joins for the first half.",
      "Tomas",
    ),
    calendar: writeCalendar("REQUEST", {
      uid: `${crypto.randomUUID()}@fjordworks.example`,
      original: "",
      sequence: 0,
      title: "Workshop planning",
      description: "Agree on the agenda and who brings what.",
      place: "Fjordworks, second floor",
      link: "https://meet.google.com/fjo-rdwo-rks",
      allDay: false,
      startAt: start,
      endAt: new Date(start.getTime() + 60 * 60_000),
      timeZone: "Europe/Stockholm",
      rules: [],
      organizer: tomas,
      guests: [guest({ ...me }, "none"), guest(ines)],
    }).ics,
  });

  // Someone who asks for a time, with an answer that is ready and uses the free ones.
  const { settings } = await getFeature(db, userId, "calendar");
  const { suggested } = await freeTimes(db, userId, {}, now);
  const times = suggested.map(({ start, end }) => ({
    start: start.toISOString(),
    end: end.toISOString(),
    text: slotText(start, zone, settings, now),
  }));
  const threadId = await receiveMail(db, box.id, {
    subject: "Half an hour next week?",
    from: nadia,
    to: [me],
    sentAt: new Date(now.getTime() - 25 * 60_000),
    html: paragraphs(
      "Hi Sam,",
      "I'd like to walk you through the new import tool. Half an hour is enough. When can we talk?",
      "Nadia",
    ),
  });
  await db
    .update(thread)
    .set({
      lane: "reply",
      ask: "Give Nadia a time for a call",
      summary: "Nadia wants half an hour to show you the new import tool.",
      choices: [
        {
          label: "Offer times",
          text: `Hi Nadia,\n\nHappy to. Would one of these work for you?\n\n${times.map((t) => `- ${t.text}`).join("\n")}\n\nSam`,
        },
        {
          label: "Ask for a recording",
          text: "Hi Nadia,\n\nMy days are full at the moment. Could you record it and send me the link?\n\nSam",
        },
      ],
      preparedAt: now,
      sortedBy: "model",
    })
    .where(eq(thread.id, threadId));
  await rememberOffer(db, userId, { threadId, times });
}
