import { and, lt, ne } from "drizzle-orm";
import type { Db } from "../../db";
import { calendarTold } from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import { tell } from "../phone/tell";
import { usersWith } from "../settings";
import { type Happening, happenings } from "./events";
import { waitingForAnswer } from "./invites";
import { SAMPLE } from "./sample";
import { addDays, DAY, dayOf, dayStart, MINUTE, wallOf } from "./time";
import { clockText } from "./words";

/** True for the first who asks, so a reminder is given once, also with several servers. */
async function first(db: Db, userId: string, key: string) {
  const [told] = await db
    .insert(calendarTold)
    .values({ userId, key })
    .onConflictDoNothing()
    .returning();
  return Boolean(told);
}

const takesPart = (h: Happening) => h.answer !== "no" && !h.held && h.status !== "cancelled";

/** Tells people on their phone what starts soon, and once a day what is ahead. */
export async function remind(db: Db, now = new Date()) {
  for (const { userId, settings } of await usersWith(db, "calendar")) {
    if (!settings.remind && !settings.overview) continue;
    const { timeZone: zone } = await getPreferences(db, userId);
    const clock = (at: Date) => clockText(at, zone, settings.clock);
    if (settings.remind) {
      const soon = await happenings(db, userId, {
        from: now,
        to: new Date(now.getTime() + DAY + MINUTE),
        zone,
        only: "shown",
      });
      for (const h of soon) {
        const lead = h.remindBefore ?? settings.remind;
        if (h.allDay || !lead || !takesPart(h) || h.start <= now) continue;
        if (h.start.getTime() - lead * MINUTE > now.getTime()) continue;
        if (!(await first(db, userId, `event ${h.key} ${h.start.toISOString()}`))) continue;
        const minutes = Math.round((h.start.getTime() - now.getTime()) / MINUTE);
        await tell(db, userId, {
          kind: "calendar",
          title: h.title,
          body: [
            minutes < 60
              ? `In ${minutes === 1 ? "a minute" : `${minutes} minutes`}, at ${clock(h.start)}`
              : `At ${clock(h.start)}`,
            h.place,
          ]
            .filter(Boolean)
            .join(". "),
          url: `/mail/calendar/${encodeURIComponent(h.key)}`,
          tag: `event ${h.id}`,
        });
      }
    }
    const today = dayOf(now, zone);
    const hour = Math.floor((wallOf(now, zone) - Date.parse(`${today}T00:00Z`)) / (60 * MINUTE));
    if (!settings.overview || hour !== settings.overviewHour) continue;
    if (!(await first(db, userId, `day ${today}`))) continue;
    const list = (
      await happenings(db, userId, {
        from: dayStart(today, zone),
        to: dayStart(addDays(today, 1), zone),
        zone,
        only: "shown",
      })
    ).filter(takesPart);
    const waiting = (await waitingForAnswer(db, userId, now)).length;
    await tell(db, userId, {
      kind: "calendar",
      title: list.length
        ? `${list.length} ${list.length === 1 ? "thing" : "things"} on your calendar today`
        : "Nothing on your calendar today",
      body: [
        list
          .slice(0, 6)
          .map((h) => (h.allDay ? h.title : `${clock(h.start)} ${h.title}`))
          .join(", "),
        waiting && `${waiting} ${waiting === 1 ? "invitation waits" : "invitations wait"} for you`,
      ]
        .filter(Boolean)
        .join(". "),
      url: "/mail/calendar",
      tag: "calendar day",
    });
  }
  await db
    .delete(calendarTold)
    // That the sample was made once is never forgotten.
    .where(
      and(lt(calendarTold.at, new Date(now.getTime() - 14 * DAY)), ne(calendarTold.key, SAMPLE)),
    );
}
