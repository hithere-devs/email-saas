import { and, eq, lt } from "drizzle-orm";
import { stopBouncing } from "./agent/pace";
import { workNext } from "./agent/run";
import { letGo } from "./agent/tasks";
import { startOnMail } from "./agent/triggers";
import { learnNext, nudgeNext, prepareNext } from "./ai/autopilot";
import { forgetEdits, learnFromEdits } from "./ai/lessons";
import { agentAtOnce, chatModel, embedder } from "./ai/model";
import { inBackground, someoneIsWaiting } from "./ai/priority";
import { getDb } from "./db";
import { user } from "./db/schema";
import { forgetApps } from "./features/apps/door";
import { featureJobs } from "./features/jobs";
import { gmailFor } from "./gmail/connect";
import { syncNext } from "./gmail/sync";
import { removeLeftoverFiles } from "./mail/files";
import { countAfterLeaving, leaveNext } from "./mail/newsletters";
import { sendDue } from "./mail/outbox";
import { readRelay } from "./mail/relay";
import { embedPending } from "./mail/search";

const DAY = 24 * 60 * 60 * 1000;

/** Sends due mail and clears out old sample visitors. */
async function deliver() {
  const db = getDb();
  await sendDue(db);
  await removeLeftoverFiles(db);
  await db
    .delete(user)
    .where(and(eq(user.isAnonymous, true), lt(user.createdAt, new Date(Date.now() - DAY))));
}

/** Reads new mail, prepares follow-ups, then learns. Does one thing and says if there is more. */
async function think() {
  if (someoneIsWaiting()) return false;
  const db = getDb();
  const model = chatModel();
  return inBackground(async (signal) => {
    try {
      if (model && (await prepareNext(db, model, { signal }))) return true;
      if (await nudgeNext(db, model, { signal })) return true;
      const embed = embedder();
      if (embed && (await embedPending(db, embed))) return true;
      if (model && (await learnFromEdits(db, model, signal))) return true;
      return model ? await learnNext(db, model, { signal }) : false;
    } catch (error) {
      if (signal.aborted) return false;
      throw error;
    }
  });
}

async function tidy() {
  await countAfterLeaving(getDb());
  await forgetEdits(getDb());
  await forgetApps(getDb());
}

/** Exchanges changes with Gmail. A few mailboxes at a time, so one large import blocks nobody. */
async function sync() {
  const db = getDb();
  const rounds = await Promise.all(Array.from({ length: 4 }, () => syncNext(db, gmailFor)));
  return rounds.some(Boolean);
}

/** Repeats a job, resting between rounds, and longer after a failure. */
function repeat(name: string, job: () => Promise<unknown>, rest: number, restAfterError: number) {
  let stopped = false;
  let wake = () => {};
  const loop = (async () => {
    while (!stopped) {
      let wait = rest;
      try {
        if ((await job()) === true) wait = 0;
      } catch (error) {
        wait = restAfterError;
        console.error(`${name} failed, will try again:`, error);
      }
      if (stopped || !wait) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  })();
  return () => {
    stopped = true;
    wake();
    return loop;
  };
}

/**
 * Runs inside the API server. Work is claimed with row locks, so several servers can run it at once.
 * Sending, syncing and thinking are separate, so a slow AI model never holds up mail.
 */
export function startWorker() {
  const stopDelivery = repeat("Sending", deliver, 1000, 1000);
  const stopThinking = repeat("Autopilot", think, 2000, 30_000);
  const stopSyncing = repeat("Syncing", sync, 1000, 5000);
  const stopWatching = repeat("Checking for bounces", () => stopBouncing(getDb()), 30_000, 30_000);
  // Several tasks can go on side by side, unless the model runs on this machine.
  const tasks = Math.min(3, agentAtOnce());
  const stopTasks = Array.from({ length: tasks }, () =>
    repeat("The agent", () => workNext(getDb()), 1000, 5000),
  );
  const stopStarting = repeat(
    "Starting tasks on new mail",
    () => startOnMail(getDb(), chatModel()),
    2000,
    15_000,
  );
  const stopLeaving = repeat("Leaving newsletters", () => leaveNext(getDb()), 5000, 30_000);
  const stopTidying = repeat("Tidying up", tidy, 3_600_000, 3_600_000);
  const stopReading = repeat(
    "Reading the tracking relay",
    () => readRelay(getDb()),
    30_000,
    60_000,
  );
  const stopFeatures = featureJobs().map(({ name, run, rest }) =>
    repeat(name, () => run(getDb()), rest, Math.max(rest, 30_000)),
  );
  return async () => {
    const working = Promise.all(stopTasks.map((stop) => stop()));
    await letGo(getDb());
    await Promise.race([working, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await Promise.all([
      stopDelivery(),
      stopSyncing(),
      stopWatching(),
      stopReading(),
      stopLeaving(),
      stopTidying(),
    ]);
    // An AI answer can take a minute. Its claim runs out by itself, so there is no need to wait.
    const slow = Promise.all([
      stopThinking(),
      stopStarting(),
      ...stopFeatures.map((stop) => stop()),
    ]);
    await Promise.race([slow, new Promise((resolve) => setTimeout(resolve, 2000))]);
  };
}
