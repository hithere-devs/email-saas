import { createHmac, randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import { mailbox, message, type TrackedLink, thread, tracking, trackingEvent } from "../db/schema";
import { env } from "../env";
import { boxIds, inView, may } from "./access";

/** Loads this soon after sending come from security scanners, not from people. */
const SCANNER_SECONDS = 10;

const decode = (url: string) => url.replaceAll("&amp;", "&");
const isAddress = /^\s*(https?:\/\/|www\.|[\w-]+(\.[\w-]+)+(\/|\s*$))/i;

/** Where tracked mail reports to. A relay only sends people to addresses that were signed here. */
export type TrackingBase = { url: string; secret?: string };
export function trackingBase(): TrackingBase {
  const { TRACKING_URL, TRACKING_SECRET, APP_URL } = env();
  return TRACKING_URL && TRACKING_SECRET
    ? { url: TRACKING_URL, secret: TRACKING_SECRET }
    : { url: APP_URL };
}
const privateHost =
  /^(localhost|127\.|\[?::1|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.local(host)?$/;
export const isPublicAddress = (url: string) => !privateHost.test(new URL(url).hostname);
/**
 * Whether other people's mail apps can reach the tracking address. Without that, mail is sent as it
 * is: links through an address that only exists on this computer would be broken for everyone else.
 */
export function canTrack() {
  const { url, secret } = trackingBase();
  // Whoever sets up a relay has put it somewhere public.
  return Boolean(secret) || isPublicAddress(url);
}

export const signLink = (secret: string, token: string, index: number, target: string) =>
  createHmac("sha256", secret)
    .update(`${token}\n${index}\n${target}`)
    .digest("base64url")
    .slice(0, 22);

/** Points links at the tracking address and adds an invisible image, so opens and clicks count. */
export function addTracking(html: string, token: string, { url: home, secret }: TrackingBase) {
  const links: TrackedLink[] = [];
  const base = `${home.replace(/\/$/, "")}/t/${token}`;
  const tracked = html.replace(
    /(<a\b[^>]*?\bhref=")(https?:[^"]+)("[^>]*>)([\s\S]*?)(?=<\/a>)/gi,
    (whole, before, url, after, label) => {
      // Text that shows one address and leads to another looks like fraud to mail services.
      if (isAddress.test(label.replace(/<[^>]+>/g, ""))) return whole;
      const target = decode(url);
      let index = links.findIndex((link) => link.url === target);
      if (index < 0) index = links.push({ url: target, clicks: 0 }) - 1;
      const signed = secret
        ? `?u=${Buffer.from(target).toString("base64url")}&amp;s=${signLink(secret, token, index, target)}`
        : "";
      return `${before}${base}/${index}${signed}${after}${label}`;
    },
  );
  return {
    links,
    // Not hidden with display:none, because some mail apps then never ask for it.
    html: `${tracked}<img src="${base}/open.gif" width="1" height="1" alt="" style="width:1px;height:1px;border:0;margin:0;padding:0">`,
  };
}

/**
 * Takes our own invisible images out of mail that comes back, like a quote under a reply. Otherwise
 * the sender would count as opening it by reading the answer.
 */
export const withoutPixels = (html: string) =>
  html.replace(/<img\b[^>]*\/t\/[\w-]{32}\/open\.gif[^>]*>/gi, "");

/** Unguessable. With a relay, the end proves that it was made here, so junk is never kept there. */
export function newToken(secret?: string) {
  if (!secret) return randomBytes(24).toString("base64url");
  const code = randomBytes(16);
  const proof = createHmac("sha256", secret).update(code).digest().subarray(0, 8);
  return Buffer.concat([code, proof]).toString("base64url");
}

export async function startTracking(
  db: Db,
  mailboxId: string,
  html: string,
  base: TrackingBase = trackingBase(),
) {
  const token = newToken(base.secret);
  const prepared = addTracking(html, token, base);
  await db.insert(tracking).values({ token, mailboxId, links: prepared.links });
  return { token, html: prepared.html };
}

/**
 * Loads by programs, which say nothing about a person reading. Apple Mail fetches every image in
 * advance and only says "Mozilla/5.0". Gmail does so now and then, with one very old browser name.
 * When someone really opens mail in Gmail, it says GoogleImageProxy.
 */
const loadedByMachine = (sentAt: Date, userAgent: string | null, at: Date) =>
  at.getTime() - sentAt.getTime() < SCANNER_SECONDS * 1000 ||
  !userAgent?.trim() ||
  userAgent.trim() === "Mozilla/5.0" ||
  /Chrome\/42\.0\.2311\.135.+Edge\/12\.246/.test(userAgent) ||
  /\b(bot|crawler|spider|scanner|preview|curl|wget|python|barracuda|proofpoint|mimecast)\b/i.test(
    userAgent,
  );

export type Visit = { userAgent: string | null; userId?: string | null; now?: Date };

async function find(db: Db, token: string, visitor: string | null | undefined) {
  const [found] = await db
    .select({
      sentAt: tracking.sentAt,
      links: tracking.links,
      /** Whoever works in the mailbox looks at its own mail, which says nothing. */
      own: visitor
        ? sql<boolean>`${mailbox.id} in ${boxIds(visitor, "read")}`
        : sql<boolean>`false`,
    })
    .from(tracking)
    .innerJoin(mailbox, eq(mailbox.id, tracking.mailboxId))
    .where(eq(tracking.token, token));
  return found ?? null;
}

export async function recordOpen(db: Db, token: string, visit: Visit) {
  const found = await find(db, token, visit.userId);
  // The sender looking at their own mail is not an open.
  if (!found || found.own) return;
  const now = visit.now ?? new Date();
  if (loadedByMachine(found.sentAt, visit.userAgent, now)) {
    await db.update(tracking).set({ autoLoadedAt: now }).where(eq(tracking.token, token));
    return;
  }
  await db
    .update(tracking)
    .set({ opens: sql`${tracking.opens} + 1`, lastOpenedAt: now })
    .where(eq(tracking.token, token));
  await db.insert(trackingEvent).values({ token, kind: "open", at: now });
}

/**
 * Counts a click and returns where the link goes. Only addresses that were in the sent mail
 * can come back, so this cannot be used to redirect people anywhere else.
 */
export async function recordClick(db: Db, token: string, index: number, visit: Visit) {
  const found = await find(db, token, visit.userId);
  const link = found?.links[index];
  if (!found || !link) return null;
  const now = visit.now ?? new Date();
  if (!found.own && !loadedByMachine(found.sentAt, visit.userAgent, now)) {
    const path = sql.raw(`'{${Math.trunc(index)},clicks}'`);
    await db
      .update(tracking)
      .set({
        // Counted inside the database, so two clicks at once both count.
        links: sql`jsonb_set(${tracking.links}, ${path}, to_jsonb((${tracking.links} #>> ${path})::int + 1))`,
        lastClickedAt: now,
      })
      .where(eq(tracking.token, token));
    await db.insert(trackingEvent).values({ token, kind: "click", link: index, at: now });
  }
  return link.url;
}

/** Never includes the token: with it, anyone could fake an open. */
export async function trackingFor(db: Db, messageIds: string[]) {
  if (!messageIds.length) return [];
  const [rows, events] = await Promise.all([
    db.select().from(tracking).where(inArray(tracking.messageId, messageIds)),
    db
      .select({
        messageId: tracking.messageId,
        kind: trackingEvent.kind,
        link: trackingEvent.link,
        at: trackingEvent.at,
      })
      .from(trackingEvent)
      .innerJoin(tracking, eq(tracking.token, trackingEvent.token))
      .where(inArray(tracking.messageId, messageIds))
      .orderBy(asc(trackingEvent.at)),
  ]);
  return rows.map(({ token: _, mailboxId: __, sentAt: ___, ...row }) => ({
    ...row,
    events: events
      .filter((e) => e.messageId === row.messageId)
      .slice(-50)
      .map(({ kind, link, at }) => ({ kind, at, url: row.links[link ?? -1]?.url ?? null })),
  }));
}

/** Opens and clicks since a moment, for telling the person. Newest last. */
export async function trackingNews(db: Db, userId: string, since: number, mailboxId?: string) {
  const rows = await db
    .select({
      id: trackingEvent.id,
      kind: trackingEvent.kind,
      at: trackingEvent.at,
      threadId: thread.id,
      mailboxId: thread.mailboxId,
      subject: message.subject,
      to: message.to,
    })
    .from(trackingEvent)
    .innerJoin(tracking, eq(tracking.token, trackingEvent.token))
    .innerJoin(message, eq(message.id, tracking.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(and(inView(db, userId, mailboxId, thread.mailboxId), gt(trackingEvent.id, since)))
    .orderBy(asc(trackingEvent.id))
    .limit(100);
  return rows;
}
export async function latestNews(db: Db, userId: string) {
  const [found] = await db
    .select({ last: sql<number>`coalesce(max(${trackingEvent.id}), 0)::int` })
    .from(trackingEvent)
    .innerJoin(tracking, eq(tracking.token, trackingEvent.token))
    .innerJoin(mailbox, eq(mailbox.id, tracking.mailboxId))
    .where(may(userId, "read", mailbox.id));
  return found?.last ?? 0;
}
