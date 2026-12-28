import { and, eq, isNull, lt, or } from "drizzle-orm";
import { chatModel } from "../../ai/model";
import { inBackground, someoneIsWaiting } from "../../ai/priority";
import type { Db } from "../../db";
import { person } from "../../db/schema";
import { getPreferences } from "../../mail/preferences";
import type { Job } from "../jobs";
import { tell } from "../phone/tell";
import { usersWith } from "../settings";
import { aboutNext } from "./ai";
import { addressesOf, joinPeople, likelySame, listPeople } from "./people";

const DAY = 86_400_000;
const localHour = (now: Date, timeZone: string) =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", timeZone }).format(now));

/** Says whose turn has come, once for each time, and never at night. */
export async function remindToWrite(db: Db, now = new Date(), say: typeof tell = tell) {
  for (const { userId, settings } of await usersWith(db, "people")) {
    if (!settings.keep || !settings.keepTell) continue;
    const { timeZone } = await getPreferences(db, userId);
    const hour = localHour(now, timeZone);
    if (hour < 9 || hour >= 20) continue;
    const { people } = await listPeople(db, userId, {
      who: "everyone",
      sort: "recent",
      due: true,
      now,
      limit: 20,
    });
    const names: string[] = [];
    for (const p of people) {
      const { personId } = await addressesOf(db, userId, p.address);
      if (!personId || !p.dueAt) continue;
      // Claimed before it is said, so two servers do not say it twice.
      const [mine] = await db
        .update(person)
        .set({ remindedAt: now })
        .where(
          and(
            eq(person.id, personId),
            or(isNull(person.remindedAt), lt(person.remindedAt, p.dueAt)),
          ),
        )
        .returning({ id: person.id });
      if (mine) names.push(p.name);
    }
    const [first, ...more] = names;
    if (first)
      await say(db, userId, {
        kind: "followup",
        title: more.length
          ? `Time to write to ${first} and ${more.length} more`
          : `Time to write to ${first}`,
        body: "You wanted to keep in touch.",
        url: more.length
          ? "/mail/people/due"
          : `/mail/people/${encodeURIComponent(people.find((p) => p.name === first)?.address ?? "")}`,
        tag: "keep-in-touch",
      });
  }
}

/** Joins addresses with the same full name, only for those who asked for that. */
export async function joinByThemselves(db: Db) {
  for (const { userId, settings } of await usersWith(db, "people")) {
    if (settings.joining !== "auto") continue;
    for (const { person: one, others } of await likelySame(db, userId))
      for (const other of others) await joinPeople(db, userId, one.address, other.address);
  }
}

export const peopleJobs: Job[] = [
  { name: "Keeping in touch", run: (db) => remindToWrite(db), rest: 15 * 60_000 },
  { name: "Joining people", run: joinByThemselves, rest: 60 * 60_000 },
  {
    name: "Writing about people",
    rest: 60_000,
    run: async (db) => {
      const model = chatModel();
      if (!model || someoneIsWaiting()) return false;
      return inBackground(async (signal) => {
        try {
          return await aboutNext(db, model, { signal });
        } catch (error) {
          if (signal.aborted) return false;
          throw error;
        }
      });
    },
  },
];
export const inDays = (days: number, now = new Date()) => new Date(now.getTime() + days * DAY);
