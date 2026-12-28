import { and, asc, eq, inArray } from "drizzle-orm";
import { localDay, nextDay } from "../../agent/pace";
import type { Db } from "../../db";
import { type Check, heldMail, mailbox, outgoing, senderCheck, senderPause } from "../../db/schema";
import { inView } from "../../mail/access";
import { getPreferences } from "../../mail/preferences";
import { countSent } from "../../mail/sent";
import { getFeature } from "../settings";
import { type Limits, mailRows, Slots } from "./limits";

/** What to put right first, the worst before the rest. */
const order: Check["name"][] = ["blocklists", "spf", "dkim", "dmarc", "mx"];

export function firstToFix(checks: Check[]) {
  const bad = checks.filter((c) => c.state === "bad");
  return order.flatMap((name) => bad.find((c) => c.name === name) ?? [])[0] ?? null;
}

/** Everything about how well mail from each mailbox arrives. */
export async function overview(db: Db, userId: string, mailboxId?: string, now = new Date()) {
  const { settings } = await getFeature(db, userId, "health");
  const boxes = await db
    .select()
    .from(mailbox)
    .where(inView(db, userId, mailboxId, mailbox.id))
    .orderBy(asc(mailbox.createdAt));
  if (!boxes.length) return [];
  const ids = boxes.map((b) => b.id);
  const { timeZone } = await getPreferences(db, userId);
  const [checks, pauses, rows, held] = await Promise.all([
    db.select().from(senderCheck).where(inArray(senderCheck.mailboxId, ids)),
    db.select().from(senderPause).where(inArray(senderPause.mailboxId, ids)),
    mailRows(db, ids, settings, { now }),
    db
      .select({
        id: heldMail.outgoingId,
        mailboxId: heldMail.mailboxId,
        why: heldMail.why,
        to: outgoing.to,
        subject: outgoing.subject,
        sendAt: outgoing.sendAt,
      })
      .from(heldMail)
      .innerJoin(outgoing, and(eq(outgoing.id, heldMail.outgoingId), eq(outgoing.status, "queued")))
      .where(inArray(heldMail.mailboxId, ids))
      .orderBy(asc(outgoing.sendAt))
      .limit(200),
  ]);
  const slots = new Slots(rows, settings, timeZone);
  return Promise.all(
    boxes.map(async (box) => {
      const check = checks.find((c) => c.mailboxId === box.id) ?? null;
      const pause = pauses.find((p) => p.mailboxId === box.id && p.state !== "over") ?? null;
      const numbers = await countSent(db, userId, box.id, now);
      const fix = firstToFix(check?.checks ?? []);
      return {
        mailboxId: box.id,
        domain: check?.domain ?? box.address.split("@").at(-1) ?? "",
        handledBy: check?.handledBy ?? null,
        checkedAt: check?.checkedAt ?? null,
        checks: check?.checks ?? [],
        fix,
        pause: pause && {
          state: pause.state,
          failed: pause.failed,
          outOf: pause.outOf,
          at: pause.at,
        },
        state:
          pause?.state === "paused"
            ? ("paused" as const)
            : fix || pause
              ? ("fix" as const)
              : !check
                ? ("unknown" as const)
                : ("good" as const),
        numbers: { ...numbers, arrived: numbers.sent - numbers.failed - numbers.delayed },
        days: settings.buildUp ? daysAhead(slots, box.id, now, timeZone) : null,
        limits: limitsOf(settings, box.id),
        held: held.filter((h) => h.mailboxId === box.id).map(({ mailboxId: _, ...h }) => h),
      };
    }),
  );
}

const limitsOf = (settings: Limits, id: string) => {
  const { startPerDay, growPerDay, topPerDay } = settings.perMailbox[id] ?? settings;
  return { startPerDay, growPerDay, topPerDay, own: id in settings.perMailbox };
};

/** Today and the next days: how many are planned, and how many may go out. */
function daysAhead(slots: Slots, mailboxId: string, now: Date, timeZone: string) {
  let day = localDay(now, timeZone);
  return Array.from({ length: 7 }, () => {
    const found = { day, used: slots.used(mailboxId, day), limit: slots.limit(mailboxId, day) };
    day = nextDay(day);
    return found;
  });
}
