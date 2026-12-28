import { and, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import { hourOn, localDay, nextDay } from "../../agent/pace";
import type { Db } from "../../db";
import { feature, heldMail, mailbox, outgoing, type Person, senderPause } from "../../db/schema";
import type { Preferences } from "../../mail/preferences";
import { type FeatureSettings, getFeature } from "../settings";
import { onNeverList } from "./never";

/*
 * How much automatic mail may leave from each mailbox, and when. Planning uses this to pick good
 * times. The moment before sending uses it again, because a lot can change in between.
 */

export type Limits = FeatureSettings<"health">;
export type Hours = { fromHour: number; toHour: number; weekdays: number[]; timeZone: string };
export type Why = "day" | "domain" | "gap";
type Mail = { mailboxId: string; to: Person[] };
type Row = { mailboxId: string; domain: string; at: Date };

const DAY = 86_400_000;
/** After this long without automatic mail, a mailbox starts from the beginning again. */
const REMEMBERS_DAYS = 30;

export const domainOf = (address = "") => address.split("@").at(-1)?.toLowerCase() ?? "";
/** 1 is Monday, 7 is Sunday. */
export const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay() || 7;

/** What is planned and sent, by mailbox and day, with room for more. */
export class Slots {
  private days = new Map<string, Map<string, { times: number[]; domains: Map<string, number> }>>();
  constructor(
    rows: Row[],
    private limits: Limits,
    private timeZone: string,
    /** The person's own pace for all their mailboxes together. */
    private together = Number.POSITIVE_INFINITY,
    private random: () => number = Math.random,
  ) {
    for (const row of rows) this.add(row);
  }

  add({ mailboxId, domain, at }: Row) {
    const day = localDay(at, this.timeZone);
    const days = this.days.get(mailboxId) ?? new Map();
    const found = days.get(day) ?? { times: [], domains: new Map() };
    found.times.push(at.getTime());
    found.domains.set(domain, (found.domains.get(domain) ?? 0) + 1);
    days.set(day, found);
    this.days.set(mailboxId, days);
  }

  used = (mailboxId: string, day: string) => this.days.get(mailboxId)?.get(day)?.times.length ?? 0;
  private usedByAll = (day: string) =>
    [...this.days.keys()].reduce((sum, id) => sum + this.used(id, day), 0);

  /** Grows with each day that mail went out, so mail services see a sender they get to know. */
  limit(mailboxId: string, day: string) {
    if (!this.limits.buildUp) return Number.POSITIVE_INFINITY;
    const { startPerDay, growPerDay, topPerDay } = this.limits.perMailbox[mailboxId] ?? this.limits;
    const oldest = new Date(new Date(`${day}T12:00:00Z`).getTime() - REMEMBERS_DAYS * DAY)
      .toISOString()
      .slice(0, 10);
    const before = [...(this.days.get(mailboxId)?.keys() ?? [])].filter(
      (d) => d < day && d >= oldest,
    ).length;
    return Math.min(Math.max(topPerDay, startPerDay), startPerDay + growPerDay * before);
  }

  private full(mailboxId: string, domain: string, day: string): "day" | "domain" | null {
    if (this.used(mailboxId, day) >= this.limit(mailboxId, day)) return "day";
    if (this.usedByAll(day) >= this.together) return "day";
    const { perDomain } = this.limits;
    const toDomain = this.days.get(mailboxId)?.get(day)?.domains.get(domain) ?? 0;
    return perDomain && toDomain >= perDomain ? "domain" : null;
  }

  /** Whether one may leave right now, or what is in the way. */
  fits({ mailboxId, to }: Mail, at: Date): Why | null {
    const day = localDay(at, this.timeZone);
    const full = this.full(mailboxId, domainOf(to[0]?.address), day);
    if (full) return full;
    const last = Math.max(0, ...(this.days.get(mailboxId)?.get(day)?.times ?? []));
    const least = this.limits.gapSeconds * (1 - this.limits.gapVariation / 100) * 1000;
    // A second is lost here and there between planning and sending.
    return at.getTime() - last < least - 1000 ? "gap" : null;
  }

  /** Only a little later, when the one before it has just left. */
  afterGap(mailboxId: string, at: Date) {
    const last = Math.max(
      0,
      ...(this.days.get(mailboxId)?.get(localDay(at, this.timeZone))?.times ?? []),
    );
    const vary = 1 + ((this.random() * 2 - 1) * this.limits.gapVariation) / 100;
    return new Date(Math.max(at.getTime() + 1000, last + this.limits.gapSeconds * 1000 * vary));
  }

  /** The next good moment, which is then taken. */
  take({ mailboxId, to }: Mail, start: Date, hours: Hours) {
    const domain = domainOf(to[0]?.address);
    const vary = () => 1 + ((this.random() * 2 - 1) * this.limits.gapVariation) / 100;
    let day = localDay(start, this.timeZone);
    let at = start;
    for (let i = 0; i < 400; i++, day = nextDay(day)) {
      const opens = Math.max(hourOn(day, hours.fromHour, this.timeZone).getTime(), start.getTime());
      const closes = hourOn(day, hours.toHour, this.timeZone).getTime();
      if (opens >= closes || !hours.weekdays.includes(weekdayOf(day))) continue;
      if (this.full(mailboxId, domain, day)) continue;
      const times = this.days.get(mailboxId)?.get(day)?.times ?? [];
      const last = Math.max(0, ...times);
      const limit = Math.min(this.limit(mailboxId, day), this.together);
      const room = limit - times.length;
      // Evenly over what is left of the day, but never closer than the person wants.
      const even = Number.isFinite(limit)
        ? Math.min(
            // One more than there is room for, so the last one is not pushed out of the day.
            (closes - Math.max(opens, last)) / (room + 1),
            ((hours.toHour - hours.fromHour) * 3_600_000) / limit,
          )
        : 0;
      const gap = Math.max(this.limits.gapSeconds * 1000, even) * vary();
      const next = last ? Math.max(opens, last + gap) : opens;
      if (next >= closes) continue;
      at = new Date(Math.ceil(next));
      break;
    }
    this.add({ mailboxId, domain, at });
    return at;
  }
}

/** Mail that counts: what the agent sends and follow-ups. By hand too, when the person wants that. */
const counted = (limits: Limits) =>
  limits.limitByHand
    ? undefined
    : or(
        isNotNull(outgoing.taskId),
        sql`exists (select 1 from follow_up_mail fm where fm.outgoing_id = ${outgoing.id} and fm.state <> 'drafted')`,
      );

export async function mailRows(
  db: Db,
  mailboxIds: string[],
  limits: Limits,
  {
    now = new Date(),
    onlySent = false,
    except,
  }: { now?: Date; onlySent?: boolean; except?: string } = {},
): Promise<Row[]> {
  if (!mailboxIds.length) return [];
  const rows = await db
    .select({
      id: outgoing.id,
      mailboxId: outgoing.mailboxId,
      to: outgoing.to,
      status: outgoing.status,
      sendAt: outgoing.sendAt,
      // When it really left. A plan can be older than that.
      sentAt: outgoing.updatedAt,
    })
    .from(outgoing)
    .where(
      and(
        inArray(outgoing.mailboxId, mailboxIds),
        inArray(outgoing.status, onlySent ? ["sent"] : ["queued", "sending", "sent"]),
        gte(outgoing.sendAt, new Date(now.getTime() - (REMEMBERS_DAYS + 1) * DAY)),
        counted(limits),
      ),
    );
  return rows.flatMap(({ id, mailboxId, to, status, sendAt, sentAt }) => {
    const at = status === "sent" ? sentAt : sendAt;
    return at && id !== except ? [{ mailboxId, domain: domainOf(to[0]?.address), at }] : [];
  });
}

/** The hours the person chose for sending many. */
export const paceHours = (prefs: Preferences): Hours => ({
  fromHour: prefs.sendFromHour,
  toHour: prefs.sendToHour,
  weekdays: prefs.sendWeekends ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5],
  timeZone: prefs.timeZone,
});

/** Times for a batch, or null while sender health is off. */
export async function carefulTimes(
  db: Db,
  userId: string,
  prefs: Preferences,
  mails: Mail[],
  start: Date,
) {
  const { on, settings } = await getFeature(db, userId, "health");
  if (!on) return null;
  const boxes = await db.select({ id: mailbox.id }).from(mailbox).where(eq(mailbox.userId, userId));
  const rows = await mailRows(
    db,
    boxes.map((b) => b.id),
    settings,
    { now: start },
  );
  const slots = new Slots(rows, settings, prefs.timeZone, prefs.sendPerDay);
  return mails.map((mail) => slots.take(mail, start, paceHours(prefs)));
}

/** The next moment for a single follow-up in its own hours. Now, while sender health is off. */
export async function carefulMoment(
  db: Db,
  userId: string,
  mail: Mail,
  now: Date,
  hours: Hours,
): Promise<Date | null> {
  const { on, settings } = await getFeature(db, userId, "health");
  if (!on) return null;
  const rows = await mailRows(db, [mail.mailboxId], settings, { now });
  return new Slots(rows, settings, hours.timeZone).take(mail, now, hours);
}

export type Verdict =
  { go: true } | { go: false; until: Date; why: Why | "paused" } | { go: false; never: string };

/** The last look before an email leaves. */
export async function mayLeave(
  db: Db,
  box: { id: string; userId: string },
  mail: Mail & { id: string; cc: Person[]; bcc: Person[] },
  limits: Limits,
  hours: Hours,
  { automatic, now }: { automatic: boolean; now: Date },
): Promise<Verdict> {
  if (automatic) {
    const [blocked] = await onNeverList(
      db,
      box.userId,
      [...mail.to, ...mail.cc, ...mail.bcc].map((p) => p.address),
    );
    if (blocked) return { go: false, never: blocked.address };
  } else if (!limits.limitByHand) return { go: true };

  const [pause] = await db.select().from(senderPause).where(eq(senderPause.mailboxId, box.id));
  if (pause?.state === "paused" && limits.onFailures === "pause")
    // It is looked at again now and then, and at once when the person goes on.
    return { go: false, until: new Date(now.getTime() + 6 * 3_600_000), why: "paused" };

  const sent = await mailRows(db, [box.id], limits, { now, onlySent: true, except: mail.id });
  const why = new Slots(sent, limits, hours.timeZone).fits(mail, now);
  if (!why) return { go: true };
  const all = await mailRows(db, [box.id], limits, { now, except: mail.id });
  const until =
    why === "gap"
      ? new Slots(sent, limits, hours.timeZone).afterGap(box.id, now)
      : new Slots(all, limits, hours.timeZone).take(mail, now, hours);
  return { go: false, until, why };
}

/** Puts an email that was about to leave back in the queue for later, and notes why. */
export async function holdUntil(
  db: Db,
  row: { id: string; mailboxId: string },
  until: Date,
  why: Why | "paused",
  now: Date,
) {
  await db
    .update(outgoing)
    .set({ status: "queued", claimedAt: null, sendAt: until })
    .where(and(eq(outgoing.id, row.id), eq(outgoing.status, "sending")));
  const held = { why, at: now };
  await db
    .insert(heldMail)
    .values({ outgoingId: row.id, mailboxId: row.mailboxId, ...held })
    .onConflictDoUpdate({ target: heldMail.outgoingId, set: held });
}

export const isHealthOn = (userId: typeof mailbox.userId) =>
  sql`exists (select 1 from ${feature} f where f.user_id = ${userId} and f.name = 'health' and f."on")`;
