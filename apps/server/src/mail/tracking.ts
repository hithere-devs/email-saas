import { randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import { mailbox, type TrackedLink, tracking } from "../db/schema";

/** Loads this soon after sending come from security scanners, not from people. */
const SCANNER_SECONDS = 10;

const decode = (url: string) => url.replaceAll("&amp;", "&");

/** Points links at this server and adds an invisible image, so opens and clicks can be counted. */
export function addTracking(html: string, token: string, appUrl: string) {
  const links: TrackedLink[] = [];
  const base = `${appUrl.replace(/\/$/, "")}/t/${token}`;
  const tracked = html.replace(
    /(<a\b[^>]*?\bhref=")(https?:[^"]+)(")/gi,
    (_, before, url, after) => {
      const target = decode(url);
      let index = links.findIndex((link) => link.url === target);
      if (index < 0) index = links.push({ url: target, clicks: 0 }) - 1;
      return `${before}${base}/${index}${after}`;
    },
  );
  return {
    links,
    html: `${tracked}<img src="${base}/open.gif" width="1" height="1" alt="" style="display:none">`,
  };
}

export async function startTracking(db: Db, mailboxId: string, html: string, appUrl: string) {
  const token = randomBytes(24).toString("base64url");
  const prepared = addTracking(html, token, appUrl);
  await db.insert(tracking).values({ token, mailboxId, links: prepared.links });
  return { token, html: prepared.html };
}

/** Apple Mail fetches every image in advance and identifies itself only as "Mozilla/5.0". */
const loadedByMachine = (sentAt: Date, userAgent: string | null, now: Date) =>
  now.getTime() - sentAt.getTime() < SCANNER_SECONDS * 1000 ||
  !userAgent ||
  userAgent.trim() === "Mozilla/5.0";

type Visit = { userAgent: string | null; userId?: string | null; now?: Date };

async function find(db: Db, token: string) {
  const [found] = await db
    .select({ sentAt: tracking.sentAt, links: tracking.links, userId: mailbox.userId })
    .from(tracking)
    .innerJoin(mailbox, eq(mailbox.id, tracking.mailboxId))
    .where(eq(tracking.token, token));
  return found ?? null;
}

export async function recordOpen(db: Db, token: string, visit: Visit) {
  const found = await find(db, token);
  // The sender looking at their own mail is not an open.
  if (!found || found.userId === visit.userId) return;
  const now = visit.now ?? new Date();
  await db
    .update(tracking)
    .set(
      loadedByMachine(found.sentAt, visit.userAgent, now)
        ? { autoLoadedAt: now }
        : { opens: sql`${tracking.opens} + 1`, lastOpenedAt: now },
    )
    .where(eq(tracking.token, token));
}

/**
 * Counts a click and returns where the link goes. Only addresses that were in the sent mail
 * can come back, so this cannot be used to redirect people anywhere else.
 */
export async function recordClick(db: Db, token: string, index: number, visit: Visit) {
  const found = await find(db, token);
  const link = found?.links[index];
  if (!found || !link) return null;
  const now = visit.now ?? new Date();
  if (found.userId !== visit.userId && !loadedByMachine(found.sentAt, visit.userAgent, now)) {
    const path = sql.raw(`'{${Math.trunc(index)},clicks}'`);
    await db
      .update(tracking)
      .set({
        // Counted inside the database, so two clicks at once both count.
        links: sql`jsonb_set(${tracking.links}, ${path}, to_jsonb((${tracking.links} #>> ${path})::int + 1))`,
        lastClickedAt: now,
      })
      .where(eq(tracking.token, token));
  }
  return link.url;
}

/** Never includes the token: with it, anyone could fake an open. */
export async function trackingFor(db: Db, messageIds: string[]) {
  if (!messageIds.length) return [];
  return db
    .select({
      messageId: tracking.messageId,
      opens: tracking.opens,
      lastOpenedAt: tracking.lastOpenedAt,
      autoLoadedAt: tracking.autoLoadedAt,
      links: tracking.links,
      lastClickedAt: tracking.lastClickedAt,
    })
    .from(tracking)
    .where(inArray(tracking.messageId, messageIds));
}
