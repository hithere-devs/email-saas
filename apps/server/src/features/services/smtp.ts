import { createTransport } from "nodemailer";
import type { Server } from "../../db/schema";
import { composeRaw } from "../../gmail/compose";
import { inWords } from "../../mail/bounce";
import type { OutgoingMail, Receipt } from "../../mail/providers";
import { mailError } from "./errors";
import { pin } from "./hosts";

type Login = { user: string; pass: string };

async function open(server: Server, auth: Login) {
  const { address, name, trusted } = await pin(server.host, server.port);
  return createTransport({
    host: address,
    port: server.port,
    secure: server.tls === "tls",
    // Never goes on in plain text when encryption fails.
    requireTLS: true,
    auth,
    tls: { servername: name, minVersion: "TLSv1.2", rejectUnauthorized: !trusted },
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 120_000,
    logger: false,
  });
}

/** Signs in without sending anything. */
export async function checkSmtp(server: Server, auth: Login) {
  const transport = await open(server, auth);
  try {
    await transport.verify();
  } finally {
    transport.close();
  }
}

const newId = (address: string) =>
  `<${crypto.randomUUID()}@${address.split("@")[1]?.replace(/[^\w.-]/g, "") || "localhost"}>`;

/** Sends one message. Never tries twice, because the first try may have worked. */
export async function deliver(
  server: Server,
  auth: Login,
  { reply, ...mail }: OutgoingMail,
  name: string,
): Promise<{ receipt: Receipt; copy: () => Promise<Buffer> }> {
  const messageId = newId(mail.from.address);
  const date = new Date();
  const compose = (keepBcc: boolean) =>
    composeRaw({
      ...mail,
      inReplyTo: reply?.rfcId,
      references: reply?.references,
      messageId,
      date,
      keepBcc,
    });
  const everyone = [...mail.to, ...mail.cc, ...mail.bcc].map((p) => p.address);
  const transport = await open(server, auth).catch((error) => {
    throw mailError(error, name);
  });
  try {
    const sent = await transport.sendMail({
      envelope: { from: mail.from.address, to: everyone },
      raw: await compose(false),
    });
    const reasons = (
      sent as { rejectedErrors?: (Error & { recipient?: string; response?: string })[] }
    ).rejectedErrors;
    return {
      receipt: {
        messageId,
        rfcId: messageId,
        threadId: reply?.externalThreadId ?? messageId,
        labels: ["SENT"],
        refused: ((sent.rejected ?? []) as (string | { address: string })[]).map((who) => {
          const address = typeof who === "string" ? who : who.address;
          const said = reasons?.find((e) => e.recipient === address)?.response ?? "";
          return {
            address: address.toLowerCase(),
            state: "failed",
            reason: inWords(said.match(/\b[45]\.\d+\.\d+\b/)?.[0] ?? "", said),
          };
        }),
      },
      // The copy for the Sent folder may say who got a blind copy.
      copy: () => compose(true),
    };
  } catch (error) {
    throw mailError(error, name);
  } finally {
    transport.close();
  }
}
