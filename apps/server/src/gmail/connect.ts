import { and, desc, eq, inArray, like } from "drizzle-orm";
import { GMAIL_SCOPE, getAuth } from "../auth";
import type { Db } from "../db";
import { account, calendarSource, mailbox, mailboxColors, user } from "../db/schema";
import { AccessLost, Budget, GmailClient } from "./client";
import type { Mailbox } from "./sync";

const budgets = new Map<string, Budget>();
const TOKEN_FAILURES_BEFORE_ASKING = 5;

/** A client for one mailbox. Tokens are stored encrypted and renewed by the sign-in library. */
export function gmailFor(
  box: Pick<Mailbox, "id" | "userId" | "accountId"> & { syncFailures?: number },
) {
  const budget = budgets.get(box.id) ?? new Budget();
  budgets.set(box.id, budget);
  let token: { value: string; until: number } | null = null;
  return new GmailClient({
    budget,
    token: async () => {
      if (token && token.until > Date.now()) return token.value;
      if (!box.accountId) throw new AccessLost();
      try {
        const { accessToken } = await getAuth().api.getAccessToken({
          body: { accountId: box.accountId, userId: box.userId },
        });
        if (!accessToken) throw new Error("Google gave no access token.");
        token = { value: accessToken, until: Date.now() + 60_000 };
        return accessToken;
      } catch (error) {
        // This also happens when Google cannot be reached, so do not give up at once.
        if ((box.syncFailures ?? 0) + 1 >= TOKEN_FAILURES_BEFORE_ASKING) throw new AccessLost();
        throw error;
      }
    },
  });
}

export class ConnectProblem extends Error {}

/** Turns a finished Google sign-in into a mailbox and starts the import. */
export async function connectGmail(
  db: Db,
  userId: string,
  clientFor: typeof gmailFor = gmailFor,
): Promise<{ id: string }> {
  const signIns = await db
    .select({ id: account.id, updatedAt: account.updatedAt })
    .from(account)
    .where(
      and(
        eq(account.userId, userId),
        eq(account.providerId, "google"),
        like(account.scope, `%${GMAIL_SCOPE}%`),
      ),
    )
    .orderBy(desc(account.updatedAt));
  const boxes = await db.select().from(mailbox).where(eq(mailbox.userId, userId));
  // The one that has no mailbox yet is what they just added. Otherwise they renewed one. Going by
  // time alone is not enough, because syncing renews the others in the background.
  const boxOf = (id: string) => boxes.find((b) => b.accountId === id);
  // Someone may use an address for its calendar only. That one is not a new mailbox, unless they
  // have just come back from Google with it.
  const calendars = await db
    .select({ id: calendarSource.accountId })
    .from(calendarSource)
    .where(eq(calendarSource.userId, userId));
  const [latest] = signIns;
  const justNow = latest && latest.updatedAt.getTime() > Date.now() - 2 * 60_000;
  const signIn =
    signIns.find((s) => !boxOf(s.id) && !calendars.some((c) => c.id === s.id)) ??
    (justNow && !boxOf(latest.id) ? latest : undefined) ??
    signIns.find((s) => boxOf(s.id)?.syncState === "reconnect") ??
    signIns[0];
  if (!signIn)
    throw new ConnectProblem(
      "Google didn't give access to your mail. Try again, and tick the box for Gmail when Google asks.",
    );
  const [person] = await db.select().from(user).where(eq(user.id, userId));
  const { emailAddress, historyId } = await clientFor({
    id: signIn.id,
    userId,
    accountId: signIn.id,
  }).profile();
  const address = emailAddress.toLowerCase();

  const known = boxes.find((b) => b.provider === "gmail" && b.address === address);
  if (known) {
    // Continue from the old bookmark. If Gmail has forgotten it, sync looks at everything again.
    await db
      .update(mailbox)
      .set({
        accountId: signIn.id,
        syncState: known.syncState === "reconnect" ? "ready" : known.syncState,
        syncFailures: 0,
        nextSyncAt: null,
        syncClaimedAt: null,
      })
      .where(eq(mailbox.id, known.id));
    return { id: known.id };
  }
  const real = boxes.filter((b) => b.provider !== "sample");
  return db.transaction(async (tx) => {
    const samples = boxes.filter((b) => b.provider === "sample").map((b) => b.id);
    if (samples.length) await tx.delete(mailbox).where(inArray(mailbox.id, samples));
    const [created] = await tx
      .insert(mailbox)
      .values({
        userId,
        provider: "gmail",
        address,
        name: person?.name || address,
        label: address.split("@")[0]?.slice(0, 24) || address,
        color: mailboxColors[real.length % mailboxColors.length],
        accountId: signIn.id,
        historyId,
        syncState: "importing",
      })
      .returning({ id: mailbox.id });
    if (!created) throw new Error("The mailbox was not saved.");
    return created;
  });
}

/** Hands the access back to Google and forgets the tokens. */
export async function revokeGoogle(db: Db, box: Pick<Mailbox, "userId" | "accountId">) {
  if (!box.accountId) return;
  try {
    const { accessToken } = await getAuth().api.getAccessToken({
      body: { accountId: box.accountId, userId: box.userId },
    });
    if (accessToken)
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: accessToken }),
        signal: AbortSignal.timeout(10_000),
      });
  } catch (error) {
    // Already withdrawn, or Google is unreachable. The tokens are forgotten here either way.
    console.error("Could not tell Google that access has ended:", error);
  }
  await db
    .update(account)
    .set({ accessToken: null, refreshToken: null, idToken: null, scope: null })
    .where(eq(account.id, box.accountId));
}
