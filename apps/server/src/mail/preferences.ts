import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { type MailboxColor, preferences } from "../db/schema";
import { findMailbox } from "./access";

export type Preferences = Omit<typeof preferences.$inferSelect, "userId">;

export async function getPreferences(db: Db, userId: string): Promise<Preferences> {
  const [found] = await db.select().from(preferences).where(eq(preferences.userId, userId));
  if (!found)
    return {
      undoSeconds: 10,
      defaultMailboxId: null,
      trackByDefault: false,
      tellOpens: true,
      remoteImages: "ask",
      afterFinish: "next",
      timeZone: "UTC",
      agentAsks: "sending",
      sendPerDay: 100,
      sendFromHour: 9,
      sendToHour: 18,
      sendWeekends: false,
      agentChecks: true,
      agentTokens: 2_000_000,
      learnEdits: true,
    };
  const { userId: _, ...rest } = found;
  return rest;
}

/** Returns false when the default mailbox is not one they can write from. */
export async function updatePreferences(db: Db, userId: string, patch: Partial<Preferences>) {
  if (patch.defaultMailboxId && !(await findMailbox(db, userId, patch.defaultMailboxId, "answer")))
    return false;
  await db
    .insert(preferences)
    .values({ userId, ...patch })
    .onConflictDoUpdate({ target: preferences.userId, set: { userId, ...patch } });
  return true;
}

export type MailboxPatch = Partial<{
  label: string;
  color: MailboxColor;
  inCombined: boolean;
  archiveOnDone: boolean;
  importDays: number | null;
  autopilotOn: boolean;
  followUpDays: number;
  style: string;
  about: string;
  signature: string;
}>;
