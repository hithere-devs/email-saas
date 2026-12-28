import { and, eq } from "drizzle-orm";
import type { Db } from "../../db";
import type { CalendarPart, EventAnswer, Guest, Person } from "../../db/schema";
import { mailbox } from "../../db/schema";
import { findMailbox } from "../../mail/access";
import { signatureHtml, textToHtml } from "../../mail/html";
import { queueDraft, saveDraft } from "../../mail/outbox";
import { getPreferences } from "../../mail/preferences";
import { getFeature } from "../settings";
import type { EventRow } from "./events";
import { type WrittenEvent, writeCalendar } from "./ics";
import { addDays } from "./time";
import { plainStyle, whenText } from "./words";

/*
 * Telling people by mail. Every calendar program understands these, so it works with anyone.
 * Mail goes through the normal queue: it can be taken back, and it never leaves twice.
 */

export type OnItsWay = { id: string; to: Person[]; sendAt: Date };

type Letter = {
  mailboxId?: string;
  threadId?: string | null;
  to: Person[];
  subject: string;
  text: string;
  part: CalendarPart;
};
async function send(db: Db, userId: string, letter: Letter): Promise<OnItsWay | null> {
  const to = letter.to.filter((p) => p.address.includes("@"));
  const box = await findMailbox(db, userId, letter.mailboxId);
  if (!box || !to.length) return null;
  const id = crypto.randomUUID();
  const saved = await saveDraft(db, userId, {
    id,
    mailboxId: box.id,
    threadId: letter.threadId ?? null,
    to: to.map(({ name, address }) => ({ name, address })),
    cc: [],
    bcc: [],
    subject: letter.subject.slice(0, 500),
    html: textToHtml(letter.text) + signatureHtml(box.signature),
    track: false,
    calendar: letter.part,
  });
  if (!saved) return null;
  const queued = await queueDraft(db, userId, id);
  return queued?.sendAt ? { id, to: letter.to, sendAt: queued.sendAt } : null;
}

/** The clock of the person who writes. */
type Clock = { zone: string; clock: "12" | "24" };
async function clockOf(db: Db, userId: string): Promise<Clock> {
  const [{ timeZone: zone }, { settings }] = await Promise.all([
    getPreferences(db, userId),
    getFeature(db, userId, "calendar"),
  ]);
  return { zone, clock: settings.clock };
}
const when = (event: WrittenEvent, { zone, clock }: Clock) => {
  const day = event.startAt.toISOString().slice(0, 10);
  return whenText(
    {
      allDay: event.allDay,
      start: event.startAt,
      end: event.endAt,
      day,
      lastDay: addDays(event.endAt.toISOString().slice(0, 10), -1),
    },
    // Many programs write every time in UTC. That is of no use to a reader.
    event.timeZone === "UTC" ? zone : event.timeZone,
    { ...plainStyle, clock },
  );
};
const facts = (event: WrittenEvent, clock: Clock) =>
  [
    `${event.title}\n${when(event, clock)}${event.rules.length ? ", and again after that" : ""}`,
    event.place && `Where: ${event.place}`,
    event.link && `Join: ${event.link}`,
  ]
    .filter(Boolean)
    .join("\n");

/** Which mailbox the person has with this address. */
async function boxWith(db: Db, userId: string, address: string | undefined) {
  if (!address) return undefined;
  const boxes = await db
    .select({ id: mailbox.id, address: mailbox.address })
    .from(mailbox)
    .where(and(eq(mailbox.userId, userId)));
  return boxes.find((box) => box.address.toLowerCase() === address.toLowerCase())?.id;
}

/** Invites guests, tells them what changed, or that it is off. */
export async function tellGuests(
  db: Db,
  userId: string,
  event: EventRow,
  kind: "new" | "changed" | "cancelled",
  only?: Guest[],
) {
  const clock = await clockOf(db, userId);
  const guests = (only ?? event.guests).filter((g) => !g.self);
  if (!guests.length) return null;
  const part = writeCalendar(kind === "cancelled" ? "CANCEL" : "REQUEST", {
    ...event,
    guests: kind === "cancelled" ? guests : event.guests,
  });
  const title = { new: "Invitation", changed: "Updated invitation", cancelled: "Cancelled" }[kind];
  const text = [
    kind === "cancelled" ? "This will not take place." : null,
    facts(event, clock),
    event.description.trim(),
    kind === "cancelled"
      ? null
      : "You can answer with the buttons in your mail or calendar, or just reply to this email.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return send(db, userId, {
    mailboxId: await boxWith(db, userId, event.organizer?.address),
    threadId: null,
    to: guests,
    subject: `${title}: ${event.title}`,
    text,
    part,
  });
}

const words: Record<EventAnswer, [subject: string, sentence: string]> = {
  yes: ["Accepted", "I'll be there."],
  no: ["Declined", "I can't make it."],
  maybe: ["Tentatively accepted", "I'm not sure yet, but I might be there."],
  none: ["Invitation", ""],
};

/** Tells the organizer whether the person comes. Only their own answer goes along, as the standard asks. */
export async function tellOrganizer(
  db: Db,
  userId: string,
  {
    event,
    me,
    answer,
    note = "",
    mailboxId,
    threadId,
  }: {
    event: WrittenEvent;
    me: Person;
    answer: EventAnswer;
    note?: string;
    mailboxId?: string;
    threadId?: string | null;
  },
) {
  if (!event.organizer) return null;
  const clock = await clockOf(db, userId);
  const [subject, sentence] = words[answer];
  const part = writeCalendar("REPLY", {
    ...event,
    guests: [{ ...me, answer }],
    description: "",
    comment: note,
  });
  return send(db, userId, {
    mailboxId,
    threadId,
    to: [event.organizer],
    subject: `${subject}: ${event.title}`,
    text: [note.trim() || sentence, facts(event, clock)].join("\n\n"),
    part,
  });
}

/** Asks the organizer for another time. Programs that know how can take it over with one click. */
export async function proposeTime(
  db: Db,
  userId: string,
  {
    event,
    me,
    startAt,
    endAt,
    note = "",
    mailboxId,
    threadId,
  }: {
    event: WrittenEvent;
    me: Person;
    startAt: Date;
    endAt: Date;
    note?: string;
    mailboxId?: string;
    threadId?: string | null;
  },
) {
  if (!event.organizer) return null;
  const clock = await clockOf(db, userId);
  const moved = { ...event, startAt, endAt, rules: event.original ? event.rules : [] };
  const part = writeCalendar("COUNTER", {
    ...moved,
    guests: [{ ...me, answer: "maybe" }],
    description: "",
    comment: note,
  });
  return send(db, userId, {
    mailboxId,
    threadId,
    to: [event.organizer],
    subject: `New time proposed: ${event.title}`,
    text: [
      note.trim() || "Could we do another time?",
      `Proposed: ${when(moved, clock)}\nNow planned: ${when(event, clock)}`,
    ].join("\n\n"),
    part,
  });
}
