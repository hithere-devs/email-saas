import { and, count, desc, eq, inArray, max, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  mailbox,
  message,
  type Person,
  senderChoice,
  type ThreadStatus,
  thread,
} from "../db/schema";
import { getFeature } from "../features/settings";
import { findMailbox, ownedBy } from "./access";
import { arrived } from "./arrive";
import { saveRule } from "./autopilot-rules";
import { withDone } from "./threads";

/*
 * Who gets in. People can be blocked, and with the screener on, someone who writes for the first
 * time waits until the person has let them in.
 */

export type Out = "trash" | "spam" | "done";
type Box = Pick<typeof mailbox.$inferSelect, "id" | "userId" | "address">;
type Latest = {
  from: Person;
  automated: boolean;
  unsubscribeUrl?: string | null;
};
const clean = (text: string) => text.trim().toLowerCase();
const domainOf = (address: string) => `@${clean(address).split("@").at(-1)}`;
/** Everyone has an address there, so sharing one says nothing about people. */
const everyones =
  /@(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|mail|zoho|yandex|fastmail|rediffmail)\.[a-z.]+$/;

/** Mail to or from this address that the person has accepted before. */
async function isKnown(db: Db, userId: string, threadId: string, address: string) {
  const [found] = await db
    .select({ id: message.id })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(
      and(
        ownedBy(db, userId, thread.mailboxId),
        sql`((not ${message.outgoing} and lower(${message.from} ->> 'address') = ${address}
              and ${thread.id} <> ${threadId} and ${thread.status} not in ('held', 'spam', 'trash'))
          or (${message.outgoing} and not ${message.away} and exists (
            select 1 from jsonb_array_elements(${message.to} || ${message.cc}) p
            where lower(p.value ->> 'address') = ${address})))`,
      ),
    )
    .limit(1);
  return Boolean(found);
}

/** Where new mail goes because of who sent it. Null means it comes in like any other. */
export async function judgeSender(
  tx: Pick<Db, "select" | "update">,
  box: Box,
  threadId: string,
  { from, automated, unsubscribeUrl }: Latest,
): Promise<ThreadStatus | null> {
  const db = tx as Db;
  const address = clean(from.address);
  if (!address || address === clean(box.address)) return null;
  const choices = await db
    .select()
    .from(senderChoice)
    .where(
      and(
        eq(senderChoice.userId, box.userId),
        inArray(senderChoice.who, [address, domainOf(address)]),
      ),
    );
  // What was said about one person counts more than what was said about everyone there.
  const choice = choices.find((c) => c.who === address) ?? choices[0];
  if (choice?.allowed) return null;
  if (choice) {
    await db
      .update(senderChoice)
      .set({ uses: sql`${senderChoice.uses} + 1` })
      .where(eq(senderChoice.id, choice.id));
    return choice.to;
  }
  const { on, settings } = await getFeature(db, box.userId, "screener");
  if (!on || (settings.mailboxIds && !settings.mailboxIds.includes(box.id))) return null;
  if (unsubscribeUrl ? !settings.newsletters : automated && !settings.notices) return null;
  const domain = domainOf(address);
  if (settings.colleagues && domain === domainOf(box.address) && !everyones.test(domain))
    return null;
  return (await isKnown(db, box.userId, threadId, address)) ? null : "held";
}

export class NotTheirs extends Error {}
/** Someone who looks after a shared mailbox decides for its owner, because it is one door. */
async function ownerOf(db: Db, userId: string, mailboxId?: string | null) {
  if (!mailboxId) return userId;
  const box = await findMailbox(db, userId, mailboxId, "manage");
  if (!box) throw new NotTheirs();
  return box.userId;
}

const from = (who: string[]) =>
  sql`(lower("thread"."people" -> 0 ->> 'address') in (${sql.join(
    who.map((w) => sql`${w}`),
    sql`, `,
  )}) or '@' || split_part(lower("thread"."people" -> 0 ->> 'address'), '@', 2) in (${sql.join(
    who.map((w) => sql`${w}`),
    sql`, `,
  )}))`;

type Decision = {
  /** Addresses, or everyone at a place, like @acme.com. */
  who: string[];
  name?: string;
  mailboxId?: string | null;
} & (
  | { allow: true; lane?: "read" | "rest" }
  | {
      allow: false;
      to?: Out;
      /** Also moves the mail from them that is here already. */
      old?: boolean;
    }
);

/** Lets someone in or keeps them out, and does the same with the mail of theirs that waits. */
export async function decideSender(db: Db, userId: string, decision: Decision) {
  const owner = await ownerOf(db, userId, decision.mailboxId);
  const who = [...new Set(decision.who.map(clean))].filter((w) =>
    /^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(w),
  );
  if (!who.length) return { moved: [] };
  const own = await db
    .select({ address: mailbox.address })
    .from(mailbox)
    .where(eq(mailbox.userId, owner));
  const mine = new Set(own.flatMap((box) => [clean(box.address)]));
  const safe = who.filter((w) => decision.allow || !mine.has(w));
  const to = decision.allow ? "trash" : (decision.to ?? "trash");
  if (safe.length)
    await db
      .insert(senderChoice)
      .values(
        safe.map((w) => ({
          userId: owner,
          who: w,
          name: decision.name ?? "",
          allowed: decision.allow,
          to,
        })),
      )
      .onConflictDoUpdate({
        target: [senderChoice.userId, senderChoice.who],
        set: { allowed: decision.allow, to, name: decision.name ?? "", createdAt: new Date() },
      });
  const theirs = and(ownedBy(db, owner, thread.mailboxId), from(safe.length ? safe : who));
  const before = await db
    .select({ id: thread.id, status: thread.status, people: thread.people })
    .from(thread)
    .where(
      and(
        theirs,
        decision.allow
          ? eq(thread.status, "held")
          : inArray(thread.status, decision.old ? ["held", "inbox", "done"] : ["held"]),
      ),
    )
    .limit(1000);
  const ids = before.map((t) => t.id);
  if (ids.length)
    await db
      .update(thread)
      .set(decision.allow ? { status: "inbox" } : withDone({ status: to }))
      .where(inArray(thread.id, ids));
  if (decision.allow) {
    if (decision.lane)
      for (const address of safe.filter((w) => !w.startsWith("@")))
        await saveRule(db, userId, {
          text: `Mail from ${decision.name || address} goes to ${decision.lane === "read" ? "Read" : "Rest"}`,
          fromAddress: address,
          action: { lane: decision.lane },
          applyTo: ids,
          mailboxId: decision.mailboxId ?? null,
        });
    for (const t of before) await arrived(db, t.id, t.people[0]?.address ?? "");
  }
  return { moved: before.map(({ id, status }) => ({ id, status })) };
}

export const listChoices = (db: Db, userId: string) =>
  db
    .select()
    .from(senderChoice)
    .where(eq(senderChoice.userId, userId))
    .orderBy(desc(senderChoice.createdAt))
    .limit(1000);

/** Forgets what was decided. Mail that was moved stays where it is. */
export async function forgetChoice(db: Db, userId: string, id: string) {
  const [gone] = await db
    .delete(senderChoice)
    .where(and(eq(senderChoice.id, id), eq(senderChoice.userId, userId)))
    .returning({ id: senderChoice.id });
  return gone ?? null;
}

/** People who wrote for the first time and wait to be let in, newest first. */
export async function listNewSenders(db: Db, userId: string, mailboxId?: string) {
  const address = sql<string>`lower(${thread.people} -> 0 ->> 'address')`;
  const here = and(
    ownedBy(db, userId, thread.mailboxId),
    mailboxId ? eq(thread.mailboxId, mailboxId) : undefined,
    eq(thread.status, "held"),
  );
  const people = await db
    .select({ address, mails: count(), last: max(thread.lastMessageAt) })
    .from(thread)
    .where(here)
    .groupBy(address)
    .orderBy(sql`max(${thread.lastMessageAt}) desc`)
    .limit(100);
  if (!people.length) return [];
  const latest = await db
    .selectDistinctOn([address], {
      address,
      id: thread.id,
      mailboxId: thread.mailboxId,
      people: thread.people,
      subject: thread.subject,
      snippet: thread.snippet,
      lane: thread.lane,
    })
    .from(thread)
    .where(here)
    .orderBy(address, desc(thread.lastMessageAt));
  return people.flatMap(({ address, mails, last }) => {
    const t = latest.find((l) => l.address === address);
    if (!t || !last) return [];
    const { people: list, id, ...rest } = t;
    return [{ ...rest, threadId: id, name: list[0]?.name ?? "", mails, lastMessageAt: last }];
  });
}

/** Mail nobody decided about does not pile up for good. It is filed, and can still be found. */
export async function tidyHeld(db: Db, userId: string, days: number, now = new Date()) {
  if (!days) return;
  await db
    .update(thread)
    .set({ status: "done" })
    .where(
      and(
        ownedBy(db, userId, thread.mailboxId),
        eq(thread.status, "held"),
        sql`${thread.lastMessageAt} < ${new Date(now.getTime() - days * 86_400_000).toISOString()}::timestamptz`,
      ),
    );
}
