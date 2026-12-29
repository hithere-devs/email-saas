import { and, count, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { localTime } from "../../ai/clock";
import type { Db } from "../../db";
import { pushDevice, pushTold, thread } from "../../db/schema";
import { inView } from "../../mail/access";
import { getPreferences } from "../../mail/preferences";
import { forMe } from "../../mail/today";
import { getFeature } from "../settings";
import { type Payload, realSend, type Send } from "./push";
import type { PhoneSettings } from "./settings";

export type News = {
  /** What it is about, so the person can choose which kinds they want. */
  kind:
    | "mail"
    | "notice"
    | "opened"
    | "followup"
    | "promise"
    | "calendar"
    | "team"
    | "agent"
    | "health";
  title: string;
  body: string;
  /** The page it opens, like /mail/followups. */
  url: string;
  /** News with the same tag replaces what is still on the screen. */
  tag?: string;
  /** Whose mail it is, when it is about mail. */
  mailboxId?: string;
  from?: { name: string; address: string };
  /** The buttons Done and Snooze act on this conversation. */
  threadId?: string;
};
export type Tools = { send?: Send; now?: Date };

const wants = (news: News, s: PhoneSettings) => {
  if (news.mailboxId && s.muted.includes(news.mailboxId)) return false;
  switch (news.kind) {
    case "mail":
      return s.mail !== "off";
    case "notice":
      return s.notices;
    case "opened":
      return s.opened !== "off";
    case "followup":
      return s.followups;
    case "promise":
      return s.promises;
    default:
      return s[news.kind];
  }
};

/** Whether the phone stays silent now, on the person's own clock. */
export function isQuiet(s: PhoneSettings, timeZone: string, now: Date) {
  const [day = "", clock = ""] = localTime(now, timeZone).split(" ");
  if (s.quietWeekends && [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) return true;
  if (!s.quiet || s.quietFrom === s.quietTo) return false;
  const hour = Number(clock.slice(0, 2));
  return s.quietFrom < s.quietTo
    ? hour >= s.quietFrom && hour < s.quietTo
    : hour >= s.quietFrom || hour < s.quietTo;
}

const names = { done: "Done", snooze: "Tomorrow", read: "Mark read" } as const;

/** Only what the person wants on a screen that others may see. */
function worded(news: News, s: PhoneSettings): Pick<Payload, "title" | "body"> {
  const { title, body, from, kind } = news;
  if (s.show === "all") return { title, body };
  const about = {
    mail: "New mail",
    notice: "Something important",
    opened: "Your mail was opened",
    followup: "Follow-ups",
    promise: "Something you promised",
    calendar: "Calendar",
    team: "Shared mailbox",
    agent: "Your agent",
    health: "Sender health",
  }[kind];
  const who = s.show === "sender" && from && (from.name || from.address);
  return { title: who || about, body: who ? about : "Open the app to see it" };
}

/** The number on the icon: conversations that wait for an answer. */
async function waitingCount(db: Db, userId: string, now: Date) {
  const [row] = await db
    .select({ n: count() })
    .from(thread)
    .where(
      and(
        inView(db, userId, undefined, thread.mailboxId),
        await forMe(db, userId),
        eq(thread.status, "inbox"),
        eq(thread.lane, "reply"),
        or(isNull(thread.snoozedUntil), lte(thread.snoozedUntil, now)),
      ),
    );
  return row?.n ?? 0;
}

/** Shows something on every device of theirs. Returns how many it reached. */
export async function deliver(
  db: Db,
  userId: string,
  payload: Payload,
  { send, now = new Date(), only }: Tools & { only?: string } = {},
) {
  const devices = await db
    .select()
    .from(pushDevice)
    .where(and(eq(pushDevice.userId, userId), only ? eq(pushDevice.id, only) : undefined));
  if (!devices.length) return 0;
  const through = send ?? (await realSend(db));
  const results = await Promise.all(
    devices.map(async (device) => {
      const result = await through(device, payload);
      const here = eq(pushDevice.id, device.id);
      if (result === "gone") await db.delete(pushDevice).where(here);
      if (result === "ok") await db.update(pushDevice).set({ reachedAt: now }).where(here);
      return result;
    }),
  );
  return results.filter((r) => r === "ok").length;
}

/** Tells someone on their phone, when they turned that on. Never throws and never waits long. */
export async function tell(db: Db, userId: string, news: News, tools: Tools = {}): Promise<void> {
  try {
    const { on, settings: s } = await getFeature(db, userId, "phone");
    if (!on || !wants(news, s)) return;
    const now = tools.now ?? new Date();
    const { timeZone } = await getPreferences(db, userId);
    const important = news.from && s.always.includes(news.from.address.toLowerCase());
    if (!important && isQuiet(s, timeZone, now)) {
      if (s.afterQuiet === "together")
        await db
          .insert(pushTold)
          .values({ userId, key: `held:${crypto.randomUUID()}`, held: news });
      return;
    }
    const { url, tag, threadId } = news;
    await deliver(
      db,
      userId,
      {
        ...worded(news, s),
        url,
        tag,
        ...(threadId &&
          s.buttons.length && {
            threadId,
            actions: s.buttons.map((action) => ({ action, title: names[action] })),
          }),
        ...(s.badge && { badge: await waitingCount(db, userId, now) }),
      },
      tools,
    );
  } catch (error) {
    console.error("A notification failed:", error);
  }
}

/** Says once what came while it was quiet. */
export async function tellHeld(db: Db, userId: string, s: PhoneSettings, tools: Tools = {}) {
  const { timeZone } = await getPreferences(db, userId);
  if (isQuiet(s, timeZone, tools.now ?? new Date())) return;
  const held = await db
    .delete(pushTold)
    .where(and(eq(pushTold.userId, userId), isNotNull(pushTold.held)))
    .returning({ news: pushTold.held });
  const news = held.flatMap((row) => (row.news && wants(row.news, s) ? [row.news] : []));
  const [first] = news;
  if (!first) return;
  const { title, body } = worded(first, s);
  await deliver(
    db,
    userId,
    news.length === 1
      ? { title, body, url: first.url, tag: first.tag }
      : {
          title: `${news.length} things while it was quiet`,
          body: news
            .slice(0, 4)
            .map((n) => worded(n, s).title)
            .join("\n"),
          url: "/mail/today",
          tag: "held",
        },
    tools,
  );
}
