import { sql } from "drizzle-orm";
import type { Db } from "../db";
import { applySenderRules } from "./autopilot-rules";

/**
 * Everything that has to happen when new mail has come in and was let in. Rules about a sender run
 * at once. The rest is only noted here, and done a moment later in the background.
 */
export async function arrived(db: Db, threadId: string, address: string) {
  await applySenderRules(db, threadId, address);
  // Tasks that start when a certain email arrives.
  await db.execute(sql`
    insert into agent_arrival (thread_id)
    select t.id from thread t inner join mailbox b on b.id = t.mailbox_id
    where t.id = ${threadId} and t.status in ('inbox', 'done')
      and exists (select 1 from agent_trigger g where g.user_id = b.user_id and g.enabled)`);
  // The answer that someone is away.
  await db.execute(sql`
    insert into away_waiting (thread_id)
    select t.id from thread t inner join mailbox b on b.id = t.mailbox_id
    inner join feature f on f.user_id = b.user_id and f.name = 'away' and f."on"
    where t.id = ${threadId} and t.status in ('inbox', 'done')
    on conflict (thread_id) do update set created_at = now(), attempts = 0`);
}
