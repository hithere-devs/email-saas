import { and, desc, eq, inArray, like } from "drizzle-orm";
import { OUTLOOK_SCOPE } from "../../auth";
import type { Db } from "../../db";
import {
  account,
  mailbox,
  mailboxColors,
  mailConnection,
  type Servers,
  user,
} from "../../db/schema";
import { getFeature, updateFeature } from "../settings";
import { mailError } from "./errors";
import { ServiceProblem } from "./hosts";
import { closeLine, openImap } from "./lines";
import { domainOf } from "./presets";
import { lockAway, openGraph } from "./service";
import { checkSmtp } from "./smtp";

const clean = (address: string) => address.trim().toLowerCase();

/** Makes the mailbox, with the choices for new mailboxes. Made-up mail makes way for real mail. */
async function addMailbox(
  db: Db,
  userId: string,
  values: { provider: "outlook" | "imap"; address: string; name: string; accountId?: string },
  connection: Omit<typeof mailConnection.$inferInsert, "mailboxId">,
) {
  const { settings } = await getFeature(db, userId, "services");
  const boxes = await db.select().from(mailbox).where(eq(mailbox.userId, userId));
  const real = boxes.filter((b) => b.provider !== "sample");
  const [person] = await db.select().from(user).where(eq(user.id, userId));
  return db.transaction(async (tx) => {
    const samples = boxes.filter((b) => b.provider === "sample").map((b) => b.id);
    if (samples.length) await tx.delete(mailbox).where(inArray(mailbox.id, samples));
    const local = values.address.split("@")[0] ?? "";
    // Two mailboxes called "info" are hard to tell apart.
    const taken = real.some((b) => b.label === local);
    const label = taken ? `${local} ${domainOf(values.address).split(".")[0]}` : local;
    const [created] = await tx
      .insert(mailbox)
      .values({
        ...values,
        userId,
        name: values.name || person?.name || values.address,
        label: label.slice(0, 24) || values.address.slice(0, 24),
        color: mailboxColors[real.length % mailboxColors.length],
        archiveOnDone: settings.archiveOnDone,
        syncState: "importing",
      })
      .returning({ id: mailbox.id });
    if (!created) throw new Error("The mailbox was not saved.");
    await tx.insert(mailConnection).values({
      folders: settings.folders,
      leaveTrash: settings.leaveTrash,
      sentCopy: settings.sentCopy,
      ...connection,
      mailboxId: created.id,
    });
    return created;
  });
}

/** Goes on where it was, with the access that was just renewed. */
const goOn = (db: Db, box: typeof mailbox.$inferSelect, accountId = box.accountId) =>
  db
    .update(mailbox)
    .set({
      accountId,
      syncState: box.syncState === "reconnect" ? "ready" : box.syncState,
      syncFailures: 0,
      nextSyncAt: null,
      syncClaimedAt: null,
    })
    .where(eq(mailbox.id, box.id));

async function allowed(db: Db, userId: string, kind: "outlook" | "imap") {
  const { on, settings } = await getFeature(db, userId, "services");
  if (!on || !settings[kind])
    throw new ServiceProblem(
      `Adding ${kind === "outlook" ? "Outlook" : "other"} mailboxes is turned off in Settings, under Other mail services.`,
    );
}

/** Turns a finished sign-in at Microsoft into a mailbox and starts the import. */
export async function connectOutlook(db: Db, userId: string): Promise<{ id: string }> {
  const signIns = await db
    .select({ id: account.id })
    .from(account)
    .where(
      and(
        eq(account.userId, userId),
        eq(account.providerId, "microsoft"),
        // Microsoft leaves out the first part of its own permissions.
        like(account.scope, `%${OUTLOOK_SCOPE.split("/").at(-1)}%`),
      ),
    )
    .orderBy(desc(account.updatedAt));
  const boxes = await db.select().from(mailbox).where(eq(mailbox.userId, userId));
  // The one that has no mailbox yet is what they just added. Otherwise they renewed one.
  const boxOf = (id: string) => boxes.find((b) => b.accountId === id);
  const signIn =
    signIns.find((s) => !boxOf(s.id)) ??
    signIns.find((s) => boxOf(s.id)?.syncState === "reconnect") ??
    signIns[0];
  if (!signIn)
    throw new ServiceProblem(
      "Microsoft didn't give access to your mail. Try again, and accept what Microsoft asks.",
    );
  const me = await openGraph({ id: signIn.id, userId, accountId: signIn.id }).me();
  const address = clean(me.mail || me.userPrincipalName || "");
  if (!address.includes("@")) throw new ServiceProblem("This Microsoft account has no mailbox.");
  const known = boxes.find((b) => b.address === address);
  if (known && known.provider !== "outlook")
    throw new ServiceProblem(`${address} is already here.`);
  if (known) {
    await goOn(db, known, signIn.id);
    return { id: known.id };
  }
  await allowed(db, userId, "outlook");
  return addMailbox(
    db,
    userId,
    { provider: "outlook", address, name: me.displayName ?? "", accountId: signIn.id },
    { name: "Outlook" },
  );
}

export type ImapForm = {
  address: string;
  password: string;
  name?: string;
  service: string;
  login: string;
  servers: Servers;
  savesSent: boolean;
};

/** Signs in to both servers, so what is saved also works. */
export async function checkServers(
  form: Pick<ImapForm, "login" | "password" | "servers" | "service">,
) {
  const auth = { user: form.login, pass: form.password };
  const name = form.service || "The mail service";
  const incoming = (async () => {
    const imap = await openImap(form.servers.imap, auth);
    try {
      // A few services let people in and then show nothing.
      const inbox = await imap.mailboxOpen("INBOX", { readOnly: true });
      return { messages: inbox.exists, live: imap.capabilities.has("IDLE") };
    } finally {
      imap.close();
    }
  })().catch((error) => {
    throw mailError(error, name);
  });
  const outgoing = checkSmtp(form.servers.smtp, auth).catch((error) => {
    const problem = mailError(error, name);
    throw problem instanceof ServiceProblem
      ? new ServiceProblem(`For sending: ${problem.message}`)
      : problem;
  });
  const [read, send] = await Promise.allSettled([incoming, outgoing]);
  if (read.status === "rejected") throw read.reason;
  if (send.status === "rejected") throw send.reason;
  return read.value;
}

/**
 * Adds a mailbox with IMAP, or gives one that is here a new password or other servers. `turnOn` is
 * for people without any mailbox, who cannot get to the settings yet.
 */
export async function connectImap(
  db: Db,
  userId: string,
  form: ImapForm,
  { turnOn = false } = {},
): Promise<{ id: string }> {
  const address = clean(form.address);
  const boxes = await db.select().from(mailbox).where(eq(mailbox.userId, userId));
  const known = boxes.find((b) => b.address === address);
  if (known && known.provider !== "imap") throw new ServiceProblem(`${address} is already here.`);
  if (turnOn && !boxes.length) await updateFeature(db, userId, "services", { on: true });
  if (!known) await allowed(db, userId, "imap");
  await checkServers(form);
  const connection = {
    name: form.service.trim().slice(0, 40) || domainOf(address),
    login: form.login.trim(),
    servers: form.servers,
    secret: await lockAway(form.password),
    savesSent: form.savesSent,
  };
  if (known) {
    await db
      .update(mailConnection)
      .set({ ...connection, problem: null })
      .where(eq(mailConnection.mailboxId, known.id));
    closeLine(known.id);
    await goOn(db, known);
    return { id: known.id };
  }
  return addMailbox(
    db,
    userId,
    { provider: "imap", address, name: form.name?.trim() ?? "" },
    connection,
  );
}

/**
 * Forgets the access before a mailbox is removed. Microsoft has no way to hand a permission back
 * from here, so its tokens are thrown away. The person can also end it on Microsoft's own page.
 */
export async function forgetAccess(
  db: Db,
  box: Pick<typeof mailbox.$inferSelect, "id" | "accountId">,
) {
  closeLine(box.id);
  if (box.accountId)
    await db
      .update(account)
      .set({
        accessToken: null,
        refreshToken: null,
        idToken: null,
        scope: null,
      })
      .where(eq(account.id, box.accountId));
}
