import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db";
import { relay } from "../db/schema";
import { recordClick, recordOpen, trackingBase } from "./tracking";

const answer = z.object({
  hits: z.array(
    z.object({
      id: z.string(),
      token: z.string(),
      link: z.number().int().nullable(),
      at: z.number(),
      agent: z.string(),
    }),
  ),
  more: z.boolean(),
});

/**
 * Fetches what the relay has seen since last time. Hits and the place where reading stopped are
 * saved together, so nothing is counted twice and nothing is lost when either side goes away.
 */
export async function readRelay(
  db: Db,
  { url, secret } = trackingBase(),
  request: typeof fetch = fetch,
) {
  if (!secret) return 0;
  await db.insert(relay).values({ url }).onConflictDoNothing();
  let count = 0;
  for (let more = true; more; ) {
    const [place] = await db.select().from(relay).where(eq(relay.url, url));
    let page: z.infer<typeof answer>;
    try {
      const from = new URL("hits", url.replace(/\/?$/, "/"));
      from.searchParams.set("after", place?.cursor ?? "");
      const response = await request(from, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`answered with ${response.status}`);
      page = answer.parse(await response.json());
    } catch (error) {
      const problem = error instanceof Error ? error.message.slice(0, 200) : "did not answer";
      await db.update(relay).set({ problem }).where(eq(relay.url, url));
      return count;
    }
    await db.transaction(async (tx) => {
      const inside = tx as unknown as Db;
      const [current] = await tx.select().from(relay).where(eq(relay.url, url)).for("update");
      // Another server was faster.
      if (current?.cursor !== (place?.cursor ?? "")) return;
      for (const hit of page.hits) {
        const visit = { userAgent: hit.agent, now: new Date(hit.at) };
        if (hit.link === null) await recordOpen(inside, hit.token, visit);
        else await recordClick(inside, hit.token, hit.link, visit);
        count++;
      }
      await tx
        .update(relay)
        .set({ cursor: page.hits.at(-1)?.id ?? current.cursor, readAt: new Date(), problem: null })
        .where(eq(relay.url, url));
    });
    more = page.more;
  }
  return count;
}

/** For Settings: whether tracked mail can report back, and by which way. */
export async function trackingWay(db: Db) {
  const { url, secret } = trackingBase();
  if (!secret) return { relay: false, problem: null, readAt: null };
  const [found] = await db.select().from(relay).where(eq(relay.url, url));
  return { relay: true, problem: found?.problem ?? null, readAt: found?.readAt ?? null };
}
