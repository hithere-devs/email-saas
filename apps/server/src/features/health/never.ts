import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { mailbox, message, neverWrite, thread } from "../../db/schema";
import { getFeature } from "../settings";

/* People automatic mail never goes to. */

const clean = (address: string) => address.trim().toLowerCase();
const domainEntry = (address: string) => `@${clean(address).split("@").at(-1)}`;
/** "Example.com" and "@example.com" both mean the whole domain. */
export const asEntry = (text: string) => {
  const entry = clean(text);
  return entry.includes("@") ? entry : `@${entry}`;
};

/** Which of these are on the list, by address or by domain. Nobody is, while the feature is off. */
export async function onNeverList(db: Db, userId: string, addresses: string[]) {
  if (!addresses.length || !(await getFeature(db, userId, "health")).on) return [];
  const wanted = [...new Set(addresses.map(clean))];
  const rows = await db
    .select()
    .from(neverWrite)
    .where(
      and(
        eq(neverWrite.userId, userId),
        isNull(neverWrite.allowedAt),
        inArray(neverWrite.address, [...new Set([...wanted, ...wanted.map(domainEntry)])]),
      ),
    );
  return wanted.flatMap((address) => {
    const hit = rows.find((r) => r.address === address || r.address === domainEntry(address));
    return hit ? [{ address, why: hit.why, note: hit.note }] : [];
  });
}

export const listNever = (db: Db, userId: string) =>
  db
    .select({
      id: neverWrite.id,
      address: neverWrite.address,
      why: neverWrite.why,
      note: neverWrite.note,
      createdAt: neverWrite.createdAt,
    })
    .from(neverWrite)
    .where(and(eq(neverWrite.userId, userId), isNull(neverWrite.allowedAt)))
    .orderBy(desc(neverWrite.createdAt))
    .limit(2000);

type Entry = { address: string; why: "failed" | "opted_out" | "person"; note?: string | null };
/** What a person or a reader decides counts again. A failure does not undo "allowed again". */
export async function addNever(db: Db, userId: string, entries: Entry[]) {
  const rows = [...new Map(entries.map((e) => [asEntry(e.address), e])).entries()];
  if (!rows.length) return 0;
  const added = await db
    .insert(neverWrite)
    .values(
      rows.map(([address, { why, note }]) => ({ userId, address, why, note: note?.slice(0, 300) })),
    )
    .onConflictDoUpdate({
      target: [neverWrite.userId, neverWrite.address],
      set: { why: sql`excluded.why`, note: sql`excluded.note`, allowedAt: null },
      setWhere: sql`${neverWrite.allowedAt} is not null and excluded.why <> 'failed'`,
    })
    .returning({ id: neverWrite.id });
  return added.length;
}

export async function allowAgain(db: Db, userId: string, address: string) {
  const [gone] = await db
    .update(neverWrite)
    .set({ allowedAt: new Date() })
    .where(
      and(
        eq(neverWrite.userId, userId),
        eq(neverWrite.address, asEntry(address)),
        isNull(neverWrite.allowedAt),
      ),
    )
    .returning({ id: neverWrite.id });
  return Boolean(gone);
}

/** Reasons that will not go away. A full mailbox or a refusal for spam says nothing about that. */
const forGood = [
  "This address does not exist",
  "Their mail server could not be found",
  "Their mailbox is switched off",
];

/** Puts addresses that turned out not to exist on the list. */
export async function fillFromFailures(db: Db, userId: string, since: Date) {
  const failed = await db
    .select({ delivery: message.delivery })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        eq(mailbox.userId, userId),
        eq(message.outgoing, true),
        isNotNull(message.sentAt),
        sql`${message.sentAt} > ${since.toISOString()}::timestamptz`,
        sql`"message"."delivery" @> '[{"state":"failed"}]'::jsonb`,
      ),
    );
  return addNever(
    db,
    userId,
    failed.flatMap(({ delivery }) =>
      delivery
        .filter((d) => d.state === "failed" && forGood.includes(d.reason))
        .map((d) => ({ address: d.address, why: "failed" as const, note: d.reason })),
    ),
  );
}
