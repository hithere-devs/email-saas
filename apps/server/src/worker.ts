import { and, eq, lt } from "drizzle-orm";
import { embedder } from "./ai/model";
import { getDb } from "./db";
import { user } from "./db/schema";
import { sendDue } from "./mail/outbox";
import { embedPending } from "./mail/search";

const DAY = 24 * 60 * 60 * 1000;

let embeddingPausedUntil = 0;

/** Sends due mail, fills in search vectors and clears out old sample visitors. */
async function tick() {
  const db = getDb();
  await sendDue(db);
  await db
    .delete(user)
    .where(and(eq(user.isAnonymous, true), lt(user.createdAt, new Date(Date.now() - DAY))));

  const embed = embedder();
  if (!embed || Date.now() < embeddingPausedUntil) return;
  try {
    await embedPending(db, embed);
  } catch (error) {
    // Word search keeps working, so wait a minute instead of filling the log.
    embeddingPausedUntil = Date.now() + 60_000;
    console.error("Could not reach the embedding model, retrying in a minute:", error);
  }
}

/**
 * Runs inside the API server. Work is claimed with row locks, so several servers can run it at once.
 * Returns a function that stops it after the current round.
 */
export function startWorker() {
  let round: Promise<void> | null = null;
  const timer = setInterval(() => {
    round ??= tick()
      .catch((error) => console.error("Background work failed, will retry:", error))
      .finally(() => {
        round = null;
      });
  }, 1000);
  return async () => {
    clearInterval(timer);
    await round;
  };
}
