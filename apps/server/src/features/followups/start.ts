import { and, eq, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db";
import {
  type FollowUpMode,
  followUp,
  followUpChoice,
  type mailbox,
  message,
  outgoing,
  type Person,
} from "../../db/schema";
import { htmlToText } from "../../mail/html";
import { isAutomatedAddress, otherPeople, sortByRules } from "../../mail/rules";
import { onNeverList } from "../health/never";
import { isOneOfMany } from "../sending";
import { getFeature } from "../settings";
import { choosePlan, type Plan } from "./plans";
import { CannotFollowUp, notFinished, type Settings, startRun } from "./runs";

/** Mail to more people than this is an announcement, not something to chase each of them for. */
const MOST_PEOPLE = 5;

type Mail = {
  to: Person[];
  cc: Person[];
  threadId: string | null;
  taskId?: string | null;
  html: string;
};
type Box = Pick<typeof mailbox.$inferSelect, "id" | "userId" | "address">;

export const isLeftOut = (address: string, leaveOut: string[]) => {
  const own = address.toLowerCase();
  const domain = own.split("@").at(-1) ?? "";
  return leaveOut.some((entry) => {
    if (entry.includes("@") && !entry.startsWith("@")) return entry === own;
    const wanted = entry.replace(/^@/, "");
    return domain === wanted || domain.endsWith(`.${wanted}`);
  });
};

/** Whether an email was ever exchanged with someone, apart from one conversation. */
async function isKnown(db: Db, userId: string, address: string, except: string | null) {
  const own = address.toLowerCase();
  const like = `%"${own.replace(/[%_\\]/g, "\\$&")}"%`;
  const found: SQL = sql`exists (
    select 1 from ${message} m
    inner join thread t on t.id = m.thread_id inner join mailbox b on b.id = t.mailbox_id
    where b.user_id = ${userId} and m.thread_id is distinct from ${except}
      and (lower(m."from" ->> 'address') = ${own} or lower(m."to"::text) like ${like})
  )`;
  const [row] =
    (await db.select({ known: sql<boolean>`${found}` }).from(sql`(select 1) one`)) ?? [];
  return Boolean(row?.known);
}

/** Whether the settings give an email a plan by themselves, before or after it is sent. */
export async function startsByItself(
  db: Db,
  settings: Settings,
  box: Box,
  mail: Mail,
  sentThreadId: string | null = null,
): Promise<boolean> {
  const { startFor, startMailboxes, leaveOut, onlyQuestions } = settings;
  if (startFor === "never") return false;
  if (startMailboxes && !startMailboxes.includes(box.id)) return false;
  const people = otherPeople([...mail.to, ...mail.cc], box.address);
  const [first] = people;
  if (!first || people.length > MOST_PEOPLE) return false;
  if (people.some((p) => isAutomatedAddress(p.address) || isLeftOut(p.address, leaveOut)))
    return false;
  if (startFor === "agent") return !mail.threadId && (await isOneOfMany(db, mail.taskId ?? null));
  if (startFor === "new")
    return !mail.threadId && !(await isKnown(db, box.userId, first.address, sentThreadId));
  if (!onlyQuestions) return true;
  const { lane } = sortByRules({
    text: htmlToText(mail.html),
    from: { name: "", address: box.address },
    to: mail.to,
    cc: mail.cc,
    outgoing: true,
    myAddress: box.address,
  });
  return lane === "waiting";
}

/** Keeps the choice for an email that has not left yet. No plan means none, whatever the settings say. */
export async function chooseFor(
  db: Db,
  userId: string,
  outgoingId: string,
  choice: { planId: string | null; mode?: FollowUpMode | null } | null,
) {
  const [own] = await db
    .select({ id: outgoing.id })
    .from(outgoing)
    .where(
      and(
        eq(outgoing.id, outgoingId),
        sql`${outgoing.mailboxId} in (select id from mailbox where user_id = ${userId})`,
        or(...(["draft", "failed", "queued"] as const).map((s) => eq(outgoing.status, s))),
      ),
    );
  if (!own) return false;
  if (!choice) {
    await db.delete(followUpChoice).where(eq(followUpChoice.outgoingId, outgoingId));
    return true;
  }
  const { planId, mode = null } = choice;
  if (planId && !(await choosePlan(db, userId, null, planId))) return false;
  await db
    .insert(followUpChoice)
    .values({ outgoingId, planId, mode })
    .onConflictDoUpdate({ target: followUpChoice.outgoingId, set: { planId, mode } });
  return true;
}

export type Expected = { plan: Plan | null; mode: FollowUpMode; chosen: boolean };
/** What will happen after an email that is still being written. */
export async function expectedFor(
  db: Db,
  box: Box,
  mail: Mail & { id?: string },
): Promise<Expected | null> {
  const { on, settings } = await getFeature(db, box.userId, "followups");
  if (!on) return null;
  const [choice] = mail.id
    ? await db.select().from(followUpChoice).where(eq(followUpChoice.outgoingId, mail.id))
    : [];
  if (choice)
    return {
      plan: choice.planId ? await choosePlan(db, box.userId, null, choice.planId) : null,
      mode: choice.mode ?? settings.mode,
      chosen: true,
    };
  const starts = await startsByItself(db, settings, box, mail);
  return {
    plan: starts ? await choosePlan(db, box.userId, settings.defaultPlanId) : null,
    mode: settings.mode,
    chosen: false,
  };
}

/** Starts the plan of an email that has just left, when it has one. */
export async function startAfterSending(
  db: Db,
  row: typeof outgoing.$inferSelect,
  box: Box,
  now: Date,
) {
  const { on, settings } = await getFeature(db, box.userId, "followups");
  if (!on) return null;
  const [sent] = await db
    .select({ threadId: outgoing.threadId })
    .from(outgoing)
    .where(eq(outgoing.id, row.id));
  if (!sent?.threadId) return null;
  const [choice] = await db
    .select()
    .from(followUpChoice)
    .where(eq(followUpChoice.outgoingId, row.id));
  if (choice && !choice.planId) return null;
  if (!choice) {
    // A plan that is already at work goes on, and counts its days from this email.
    const [running] = await db
      .select({ id: followUp.id })
      .from(followUp)
      .where(and(eq(followUp.threadId, sent.threadId), notFinished));
    if (running || !(await startsByItself(db, settings, box, row, sent.threadId))) return null;
    if (
      (
        await onNeverList(
          db,
          box.userId,
          row.to.map((p) => p.address),
        )
      ).length
    )
      return null;
  }
  const plan = await choosePlan(db, box.userId, settings.defaultPlanId, choice?.planId);
  if (!plan) return null;
  try {
    return await startRun(db, box.userId, {
      threadId: sent.threadId,
      plan,
      mode: choice?.mode,
      automatic: !choice,
      now,
    });
  } catch (error) {
    // Such as an answer that was faster than this.
    if (error instanceof CannotFollowUp) return null;
    throw error;
  }
}
