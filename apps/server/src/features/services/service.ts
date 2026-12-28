import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { getAuth } from "../../auth";
import type { Db } from "../../db";
import { feature, mailbox, mailConnection, thread } from "../../db/schema";
import { authSecret } from "../../env";
import { syncDue, waitingToGo } from "../../mail/incoming";
import { AccessEnded, type Mailbox, type MailService } from "../../mail/service";
import { tell } from "../phone/tell";
import { type FeatureSettings, getFeature, usersWith } from "../settings";
import { GraphClient, OutlookLost } from "./graph";
import { ServiceProblem } from "./hosts";
import { imapService } from "./imap";
import { closeLinesExcept } from "./lines";
import { outlookService } from "./outlook";
import type { Connection } from "./places";

/** Passwords are kept the way the keys of the agent's connections are. */
export const lockAway = (secret: string) => symmetricEncrypt({ key: authSecret(), data: secret });
const reveal = (secret: string) => symmetricDecrypt({ key: authSecret(), data: secret });

const TOKEN_FAILURES_BEFORE_ASKING = 5;
export type Graph = (
  box: Pick<Mailbox, "id" | "userId" | "accountId"> & { syncFailures?: number },
) => GraphClient;

const clients = new Map<string, GraphClient>();
/** A client for one mailbox. Kept, because Microsoft counts requests for each of them. */
export const graphFor: Graph = (box) => {
  const key = `${box.id} ${box.accountId}`;
  const have = clients.get(key);
  if (have) return have;
  let token: { value: string; until: number } | null = null;
  const client = new GraphClient({
    token: async () => {
      if (token && token.until > Date.now()) return token.value;
      if (!box.accountId) throw new OutlookLost();
      try {
        const { accessToken } = await getAuth().api.getAccessToken({
          body: { accountId: box.accountId, userId: box.userId },
        });
        if (!accessToken) throw new Error("Microsoft gave no access token.");
        token = { value: accessToken, until: Date.now() + 60_000 };
        failures = 0;
        return accessToken;
      } catch (error) {
        // This also happens when Microsoft cannot be reached, so do not give up at once.
        if (++failures >= TOKEN_FAILURES_BEFORE_ASKING) throw new OutlookLost();
        throw error;
      }
    },
  });
  let failures = 0;
  clients.set(key, client);
  return client;
};
let connectGraph: Graph = graphFor;
/** Lets tests put a pretend Outlook in place of the real one. */
export const useGraph = (graph: Graph | null) => {
  connectGraph = graph ?? graphFor;
};
export const openGraph: Graph = (box) => connectGraph(box);

export async function findConnection(db: Db, mailboxId: string): Promise<Connection | null> {
  const [found] = await db
    .select()
    .from(mailConnection)
    .where(eq(mailConnection.mailboxId, mailboxId));
  return found ?? null;
}

async function build(
  db: Db,
  box: Mailbox,
  settings: FeatureSettings<"services">,
): Promise<MailService> {
  const connection = await findConnection(db, box.id);
  if (!connection)
    throw new ServiceProblem("This mailbox was not set up completely. Add it again.");
  if (box.provider === "outlook")
    return outlookService(db, box, connection, openGraph(box), settings);
  if (!connection.secret) throw new AccessEnded("The password of this mailbox is missing.");
  const auth = { user: connection.login, pass: await reveal(connection.secret) };
  return imapService(db, box, connection, { settings, auth });
}

/** The mail service of an Outlook or IMAP mailbox. Refuses while the feature is off. */
export async function otherService(db: Db, box: Mailbox): Promise<MailService> {
  const { on, settings } = await getFeature(db, box.userId, "services");
  if (!on)
    throw new ServiceProblem(
      "This mailbox is paused, because Other mail services is off. Turn it on in Settings.",
    );
  return build(db, box, settings);
}

/** Changes made here go out within seconds, however rarely new mail is asked for. */
const hasChanges = and(
  eq(mailbox.syncFailures, 0),
  or(isNull(mailbox.syncedAt), lte(mailbox.syncedAt, sql`now() - interval '3 seconds'`)),
  sql`exists (
    select 1 from ${thread}
    left join ${mailConnection} on ${mailConnection.mailboxId} = ${thread.mailboxId}
    where ${thread.mailboxId} = ${mailbox.id}
      and case when coalesce(${mailConnection.leaveTrash}, false)
        then ${waitingToGo(true)} else ${waitingToGo()} end
  )`,
);

/** Looks after the Outlook and IMAP mailboxes of everyone who has the feature on. */
export async function syncOthers(db: Db, now = new Date()) {
  const people = await usersWith(db, "services");
  const looked = await syncDue(db, {
    providers: ["outlook", "imap"],
    now,
    only: sql`exists (select 1 from ${feature} f where f.user_id = ${mailbox.userId} and f.name = 'services' and f."on")`,
    soon: hasChanges,
    connect: async (box) => {
      const mine = people.find((p) => p.userId === box.userId);
      if (!mine) throw new ServiceProblem("This mailbox is paused.");
      return build(db, box, mine.settings);
    },
    settled: async (box, error) => {
      const problem = !error
        ? null
        : error instanceof ServiceProblem || error instanceof AccessEnded
          ? error.message
          : "It answered with something unexpected.";
      await db.update(mailConnection).set({ problem }).where(eq(mailConnection.mailboxId, box.id));
      const settings = people.find((p) => p.userId === box.userId)?.settings;
      if (error instanceof AccessEnded && settings?.tellLost)
        await tell(db, box.userId, {
          kind: "notice",
          title: `${box.label || box.address} is disconnected`,
          body: "New mail won't arrive until you connect it again.",
          url: `/mail/settings/${box.id}`,
          tag: `lost-${box.id}`,
        });
    },
  });
  return Boolean(looked);
}

/** Ends open lines of mailboxes that were removed or paused. */
export async function tidyLines(db: Db) {
  const keep = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .innerJoin(feature, and(eq(feature.userId, mailbox.userId), eq(feature.name, "services")))
    .where(and(eq(feature.on, true), eq(mailbox.provider, "imap")));
  closeLinesExcept(new Set(keep.map((box) => box.id)));
}
