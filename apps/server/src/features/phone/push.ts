import { createHash } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
// @ts-expect-error It comes without types. What is used of it is described below.
import * as webPush from "web-push";
import type { Db } from "../../db";
import { type pushDevice, pushKey } from "../../db/schema";
import { authSecret, env } from "../../env";

const { generateVAPIDKeys, sendNotification } = webPush as {
  generateVAPIDKeys: () => { publicKey: string; privateKey: string };
  sendNotification: (
    device: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      TTL: number;
      urgency: "normal" | "high";
      topic?: string;
      timeout: number;
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
    },
  ) => Promise<unknown>;
};

export type Device = typeof pushDevice.$inferSelect;
export type Payload = {
  title: string;
  body: string;
  url: string;
  tag?: string;
  /** Buttons under it, and the conversation they act on. */
  actions?: { action: string; title: string }[];
  threadId?: string;
  /** The number on the app's icon. Left out when the person does not want one. */
  badge?: number;
};
/** Delivers to one device. "gone" means it no longer wants anything, so it is forgotten. */
export type Send = (device: Device, payload: Payload) => Promise<"ok" | "gone" | "failed">;

/**
 * The browser says where messages for it go, and this server then calls that address. Only the
 * services of the browsers themselves are called, so nobody can point it at something else.
 */
const services = [
  /^fcm\.googleapis\.com$/,
  /^([\w-]+\.)*push\.services\.mozilla\.com$/,
  /^([\w-]+\.)*push\.apple\.com$/,
  /^([\w-]+\.)*notify\.windows\.com$/,
];
export function isPushService(endpoint: string) {
  const { protocol, hostname, port, username } = new URL(endpoint);
  return protocol === "https:" && !port && !username && services.some((s) => s.test(hostname));
}

const KEY = "this server";
/** The keys of this server. The same ones forever, because every device agreed to exactly these. */
export async function serverKeys(db: Db) {
  const find = async () => (await db.select().from(pushKey).where(eq(pushKey.id, KEY)))[0];
  let row = await find();
  if (!row) {
    const { publicKey, privateKey } = generateVAPIDKeys();
    await db
      .insert(pushKey)
      .values({
        id: KEY,
        publicKey,
        privateKey: await symmetricEncrypt({ key: authSecret(), data: privateKey }),
      })
      .onConflictDoNothing();
    row = await find();
  }
  if (!row) throw new Error("The keys for notifications were not saved.");
  return {
    publicKey: row.publicKey,
    privateKey: await symmetricDecrypt({ key: authSecret(), data: row.privateKey }),
  };
}

/** Who to contact about these messages. Push services ask for it, and get no personal address. */
const subject = () =>
  env().APP_URL.startsWith("https://")
    ? env().APP_URL
    : "https://github.com/hithere-devs/email-saas";

export async function realSend(db: Db): Promise<Send> {
  const keys = await serverKeys(db);
  return async ({ endpoint, p256dh, auth }, payload) => {
    try {
      await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify(payload), {
        vapidDetails: { subject: subject(), ...keys },
        // Older news than this is no news any more.
        TTL: 12 * 3600,
        urgency: "high",
        timeout: 10_000,
        // While a phone is off, a newer message about the same thing takes the place of this one.
        ...(payload.tag && {
          topic: createHash("sha256").update(payload.tag).digest("base64url").slice(0, 32),
        }),
      });
      return "ok";
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return "gone";
      console.error("A notification was not delivered:", status ?? (error as Error).message);
      return "failed";
    }
  };
}
