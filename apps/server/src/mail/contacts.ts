import { sql } from "drizzle-orm";
import type { Db } from "../db";
import type { Person } from "../db/schema";
import { boxIds } from "./access";

/** Everyone in the user's conversations, most frequent first. */
export async function listContacts(db: Db, userId: string, mailboxId?: string): Promise<Person[]> {
  const people = sql`(
    select p.value ->> 'name' as name, lower(p.value ->> 'address') as address
    from message m
    inner join thread t on t.id = m.thread_id
    inner join mailbox b on b.id = t.mailbox_id
    cross join lateral jsonb_array_elements(jsonb_build_array(m."from") || m."to" || m.cc) p(value)
    where b.id in ${boxIds(userId, "read")} and t.status not in ('spam', 'held')
      and (${mailboxId ?? null}::text is null or b.id = ${mailboxId ?? null})
      and lower(p.value ->> 'address') not in (
        select lower(address) from mailbox where id in ${boxIds(userId, "read")}
      )
  ) as people`;
  return db
    .select({ name: sql<string>`max(name)`, address: sql<string>`address` })
    .from(people)
    .groupBy(sql`address`)
    .orderBy(sql`count(*) desc, address`)
    .limit(500);
}
