import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, asc, eq, inArray, isNull, like, lt, lte, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { account, calendar, calendarSource, feature, mailbox, user } from "../../db/schema";
import { authSecret, googleEnabled } from "../../env";
import { GmailError } from "../../gmail/client";
import { gmailFor } from "../../gmail/connect";
import { getPreferences } from "../../mail/preferences";
import { getFeature } from "../settings";
import { type Download, download, feedAddress, readFeed, saveFeed } from "./feed";
import {
  CALENDAR_SCOPES,
  CalendarProblem,
  type ConnectCalendar,
  forgetTokens,
  type GoogleCalendar,
  googleFor,
  syncCalendar,
} from "./google";
import { MINUTE } from "./time";

type Source = typeof calendarSource.$inferSelect;
export type Ways = {
  connect?: ConnectCalendar;
  download?: Download;
  gmail?: typeof gmailFor;
  now?: Date;
};

const colors = ["sky", "leaf", "sun", "rose", "sea", "clay", "plum", "stone"];
const EVENTS = CALENDAR_SCOPES[1] as string;

export const myAddresses = async (db: Db, userId: string) =>
  (
    await db.select({ address: mailbox.address }).from(mailbox).where(eq(mailbox.userId, userId))
  ).map((box) => box.address.toLowerCase());

/** Every calendar with where it comes from, and the Google addresses that could still be added. */
export async function listSources(db: Db, userId: string) {
  const [sources, calendars, accounts, boxes, [person]] = await Promise.all([
    db
      .select()
      .from(calendarSource)
      .where(eq(calendarSource.userId, userId))
      .orderBy(asc(calendarSource.createdAt)),
    db
      .select()
      .from(calendar)
      .where(eq(calendar.userId, userId))
      .orderBy(sql`${calendar.main} desc`, asc(calendar.name)),
    db
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, "google"))),
    db
      .select({ address: mailbox.address, accountId: mailbox.accountId })
      .from(mailbox)
      .where(and(eq(mailbox.userId, userId), eq(mailbox.provider, "gmail"))),
    db.select({ guest: user.isAnonymous }).from(user).where(eq(user.id, userId)),
  ]);
  return {
    // A sample visitor is gone after a day, and would take the connection along.
    google: googleEnabled() && !person?.guest,
    /** Mailboxes whose calendar is not here yet. */
    canAdd: boxes
      .filter(
        (box) =>
          accounts.some((a) => a.id === box.accountId) &&
          !sources.some((s) => s.accountId === box.accountId),
      )
      .map((box) => box.address),
    sources: sources.map(({ id, kind, name, state, problem, failures, syncedAt }) => ({
      id,
      kind,
      name,
      state,
      problem: state !== "ready" || failures >= 3 ? problem : null,
      syncedAt,
      calendars: calendars
        .filter((c) => c.sourceId === id)
        .map(({ id, name, color, canWrite, main, shown, busy }) => ({
          id,
          name,
          color,
          canWrite,
          main,
          shown,
          busy,
        })),
    })),
  };
}
export type Sources = Awaited<ReturnType<typeof listSources>>;

/**
 * Called when Google sends the person back. Which sign-in they used is seen from its permissions,
 * and every one that has them gets its calendars.
 */
export async function connectGoogleCalendar(db: Db, userId: string, ways: Ways = {}) {
  forgetTokens();
  const accounts = await db
    .select({ id: account.id })
    .from(account)
    .where(
      and(
        eq(account.userId, userId),
        eq(account.providerId, "google"),
        like(account.scope, `%${EVENTS}%`),
      ),
    );
  if (!accounts.length)
    throw new CalendarProblem(
      "scope",
      "Google gave no access to your calendars. Try again, and tick both boxes for Calendar when Google asks. Your mail keeps working either way.",
    );
  const known = await db.select().from(calendarSource).where(eq(calendarSource.userId, userId));
  let connected = 0;
  let problem: unknown = null;
  for (const { id: accountId } of accounts) {
    const before = known.find((s) => s.accountId === accountId);
    if (before?.state === "ready") {
      connected++;
      continue;
    }
    const client = (ways.connect ?? googleFor)({ accountId, userId });
    try {
      // The list also says whose account this is, and shows at once whether everything is set up.
      const list = await client.calendars();
      const own = list.find((c) => c.primary);
      const values = {
        name: own?.id ?? "Google",
        state: "ready" as const,
        problem: null,
        failures: 0,
        nextSyncAt: null,
        claimedAt: null,
      };
      const [source] = await db
        .insert(calendarSource)
        .values({ userId, kind: "google", accountId, ...values })
        .onConflictDoUpdate({
          target: [calendarSource.userId, calendarSource.accountId],
          set: values,
        })
        .returning();
      if (source) await saveList(db, source, list);
      connected++;
    } catch (error) {
      problem = error;
    }
  }
  const lostMail = await checkMail(
    db,
    userId,
    accounts.map((a) => a.id),
    ways,
  );
  if (!connected) throw problem;
  return { connected, lostMail };
}

/**
 * Google asks for mail and calendar together, and someone can untick the box for mail. The new
 * access then works for the calendar only, so their mailbox says at once that it needs them.
 */
async function checkMail(db: Db, userId: string, accountIds: string[], ways: Ways) {
  const boxes = await db
    .select()
    .from(mailbox)
    .where(and(eq(mailbox.userId, userId), inArray(mailbox.accountId, accountIds)));
  const lost: string[] = [];
  for (const box of boxes.filter((b) => b.provider === "gmail")) {
    const error = await (ways.gmail ?? gmailFor)(box)
      .profile()
      .then(
        () => null,
        (error: unknown) => error,
      );
    if (
      !(error instanceof GmailError && error.status === 403 && /insufficient/i.test(error.reason))
    )
      continue;
    await db.update(mailbox).set({ syncState: "reconnect" }).where(eq(mailbox.id, box.id));
    lost.push(box.address);
  }
  return lost;
}

async function saveList(
  db: Db,
  source: Source,
  list: Awaited<ReturnType<GoogleCalendar["calendars"]>>,
) {
  const [{ count } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(calendar)
    .where(eq(calendar.userId, source.userId));
  for (const [index, entry] of list.entries()) {
    const own = entry.accessRole === "owner" || entry.accessRole === "writer";
    const values = {
      name: (entry.summaryOverride ?? entry.summary ?? entry.id).slice(0, 200),
      timeZone: entry.timeZone ?? "UTC",
      canWrite: own,
      main: Boolean(entry.primary),
    };
    await db
      .insert(calendar)
      .values({
        ...values,
        sourceId: source.id,
        userId: source.userId,
        externalId: entry.id,
        color: colors[(count + index) % colors.length] as string,
        shown: entry.primary || Boolean(entry.selected),
        // Holidays and other people's calendars do not make this person busy.
        busy: own,
      })
      // What the person chose about it stays.
      .onConflictDoUpdate({ target: [calendar.sourceId, calendar.externalId], set: values });
  }
  await db.delete(calendar).where(
    and(
      eq(calendar.sourceId, source.id),
      list.length
        ? notInArray(
            calendar.externalId,
            list.map((c) => c.id),
          )
        : undefined,
    ),
  );
  await db
    .update(calendarSource)
    .set({ listedAt: new Date() })
    .where(eq(calendarSource.id, source.id));
}

/** Adds a calendar by its address. It is read first, so a wrong address is noticed at once. */
export async function addFeed(
  db: Db,
  userId: string,
  { url, name }: { url: string; name?: string },
  ways: Ways = {},
) {
  const address = feedAddress(url);
  if (!address) throw new CalendarProblem("refused", "That is not a web address.");
  const answer = await (ways.download ?? download)(address, null);
  if (answer === "same") throw new CalendarProblem("refused", "The address gave nothing to read.");
  const { timeZone } = await getPreferences(db, userId);
  const read = readFeed(answer.text, timeZone);
  const title = name?.trim() || read.name || new URL(address).hostname;
  const secret = await symmetricEncrypt({ key: authSecret(), data: address });
  const [source] = await db
    .insert(calendarSource)
    .values({
      userId,
      kind: "feed",
      name: new URL(address).hostname,
      secret,
      etag: answer.etag,
      syncedAt: new Date(),
      nextSyncAt: new Date(Date.now() + 60 * MINUTE),
    })
    .returning();
  if (!source) throw new Error("The calendar was not saved.");
  const target = await addCalendar(db, source, { name: title, canWrite: false });
  await saveFeed(db, target, read, await myAddresses(db, userId));
  return { id: source.id, events: read.events.length };
}

async function addCalendar(
  db: Db,
  source: Source,
  { name, canWrite }: { name: string; canWrite: boolean },
) {
  const mine = eq(calendar.userId, source.userId);
  const have = await db.select({ main: calendar.main }).from(calendar).where(mine);
  const { timeZone } = await getPreferences(db, source.userId);
  const [target] = await db
    .insert(calendar)
    .values({
      sourceId: source.id,
      userId: source.userId,
      externalId: "only",
      name: name.slice(0, 200),
      color: colors[have.length % colors.length] as string,
      canWrite,
      timeZone,
      main: canWrite && !have.some((c) => c.main),
    })
    .returning();
  if (!target) throw new Error("The calendar was not saved.");
  return target;
}

/** A calendar that lives in this app only, for people without Google Calendar. */
export async function addOwnCalendar(db: Db, userId: string, name: string) {
  const [source] = await db
    .insert(calendarSource)
    .values({ userId, kind: "here", name: "Kept in this app", syncedAt: new Date() })
    .returning();
  if (!source) throw new Error("The calendar was not saved.");
  return addCalendar(db, source, { name, canWrite: true });
}

export async function removeSource(db: Db, userId: string, id: string) {
  const [gone] = await db
    .delete(calendarSource)
    .where(and(eq(calendarSource.id, id), eq(calendarSource.userId, userId)))
    .returning({ id: calendarSource.id });
  return Boolean(gone);
}

export async function updateCalendar(
  db: Db,
  userId: string,
  id: string,
  patch: Partial<Pick<typeof calendar.$inferInsert, "shown" | "busy" | "color" | "name">>,
) {
  const [saved] = await db
    .update(calendar)
    .set(patch)
    .where(and(eq(calendar.id, id), eq(calendar.userId, userId)))
    .returning({ id: calendar.id, sourceId: calendar.sourceId });
  // A calendar that was not followed until now has to be read first.
  if (saved && (patch.shown || patch.busy))
    await db
      .update(calendarSource)
      .set({ nextSyncAt: null })
      .where(eq(calendarSource.id, saved.sourceId));
  return Boolean(saved);
}

/** Asks for changes now instead of at the next round. */
export const refreshSources = (db: Db, userId: string) =>
  db
    .update(calendarSource)
    .set({ nextSyncAt: null })
    .where(and(eq(calendarSource.userId, userId), eq(calendarSource.state, "ready")));

const CLAIM = 5 * MINUTE;

/** Brings the next calendar source up to date that is due. False when there is none. */
export async function syncNextSource(db: Db, ways: Ways = {}): Promise<boolean> {
  const now = ways.now ?? new Date();
  const due = db
    .select({ id: calendarSource.id })
    .from(calendarSource)
    .innerJoin(
      feature,
      and(
        eq(feature.userId, calendarSource.userId),
        eq(feature.name, "calendar"),
        eq(feature.on, true),
      ),
    )
    .where(
      and(
        inArray(calendarSource.kind, ["google", "feed"]),
        eq(calendarSource.state, "ready"),
        or(isNull(calendarSource.nextSyncAt), lte(calendarSource.nextSyncAt, now)),
        or(
          isNull(calendarSource.claimedAt),
          lt(calendarSource.claimedAt, new Date(now.getTime() - CLAIM)),
        ),
      ),
    )
    .orderBy(sql`${calendarSource.nextSyncAt} nulls first`)
    .limit(1)
    .for("update", { of: calendarSource, skipLocked: true });
  const [source] = await db
    .update(calendarSource)
    .set({ claimedAt: now })
    .where(inArray(calendarSource.id, due))
    .returning();
  if (!source) return false;
  const { settings } = await getFeature(db, source.userId, "calendar");
  const every = (source.kind === "google" ? settings.googleEvery : settings.feedEvery) * MINUTE;
  try {
    if (source.kind === "google") await syncGoogle(db, source, ways, now);
    else await syncFeed(db, source, ways);
    await db
      .update(calendarSource)
      .set({
        claimedAt: null,
        failures: 0,
        problem: null,
        syncedAt: now,
        nextSyncAt: new Date(now.getTime() + every),
      })
      .where(eq(calendarSource.id, source.id));
  } catch (error) {
    const known = error instanceof CalendarProblem ? error : null;
    if (!known) console.error("A calendar could not be read:", error);
    const failures = source.failures + 1;
    await db
      .update(calendarSource)
      .set({
        claimedAt: null,
        failures,
        problem: known?.message ?? "The calendar could not be read. Trying again by itself.",
        state:
          known?.kind === "off"
            ? "off"
            : known?.kind === "reconnect" || known?.kind === "scope"
              ? "reconnect"
              : "ready",
        nextSyncAt: new Date(now.getTime() + Math.max(every, Math.min(2 ** failures, 60) * MINUTE)),
      })
      .where(eq(calendarSource.id, source.id));
  }
  return true;
}

const RELIST = 30 * MINUTE;
async function syncGoogle(db: Db, source: Source, ways: Ways, now: Date) {
  const client = (ways.connect ?? googleFor)(source);
  if (!source.listedAt || source.listedAt.getTime() < now.getTime() - RELIST)
    await saveList(db, source, await client.calendars());
  const targets = await db
    .select()
    .from(calendar)
    .where(
      and(
        eq(calendar.sourceId, source.id),
        or(eq(calendar.shown, true), eq(calendar.busy, true), eq(calendar.main, true)),
      ),
    );
  for (const target of targets) {
    try {
      await syncCalendar(db, client, target, now);
    } catch (error) {
      // One calendar that is no longer shared does not hold up the others.
      if (!(error instanceof CalendarProblem && ["gone", "refused"].includes(error.kind)))
        throw error;
    }
  }
}

async function syncFeed(db: Db, source: Source, ways: Ways) {
  if (!source.secret) throw new CalendarProblem("refused", "The address is missing.");
  const url = await symmetricDecrypt({ key: authSecret(), data: source.secret });
  const answer = await (ways.download ?? download)(url, source.etag);
  if (answer === "same") return;
  const [target] = await db.select().from(calendar).where(eq(calendar.sourceId, source.id));
  if (!target) return;
  await saveFeed(
    db,
    target,
    readFeed(answer.text, target.timeZone),
    await myAddresses(db, source.userId),
  );
  await db
    .update(calendarSource)
    .set({ etag: answer.etag })
    .where(eq(calendarSource.id, source.id));
}
