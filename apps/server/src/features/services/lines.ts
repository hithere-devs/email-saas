import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import type { Server } from "../../db/schema";
import type { Mailbox } from "../../mail/service";
import { pin } from "./hosts";

export type Login = { user: string; pass: string };

/** Opens a connection that is encrypted from the start, or not at all. */
export async function openImap(server: Server, auth: Login, { live = false } = {}) {
  const { address, name, trusted } = await pin(server.host, server.port);
  const imap = new ImapFlow({
    host: address,
    servername: name,
    port: server.port,
    secure: server.tls === "tls",
    // Without this, a connection that can't be encrypted would go on in plain text.
    ...(server.tls === "starttls" && { doSTARTTLS: true }),
    auth,
    logger: false,
    emitLogs: false,
    clientInfo: { name: "Hithere Mail" },
    disableAutoIdle: !live,
    autoIdleDelay: 1000,
    maxIdleTime: 9 * 60_000,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 10 * 60_000,
    maxLiteralSize: 160 * 1024 * 1024,
    maxResponseSize: 200 * 1024 * 1024,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: !trusted },
  });
  // Errors also come up where they happen. Without a listener they would end the whole server.
  imap.on("error", () => {});
  try {
    await imap.connect();
  } catch (error) {
    imap.close();
    throw error;
  }
  return imap;
}

/* One line for each mailbox, used for looking, filing and fetching files alike. */

export type Line = { imap: ImapFlow; key: string; busy: number; missed: boolean; news: () => void };
const lines = new Map<string, Line>();
const opening = new Map<string, Promise<Line>>();

export async function lineFor(
  box: Pick<Mailbox, "id">,
  server: Server,
  auth: Login,
  live: boolean,
  onNews: () => void,
): Promise<Line> {
  const key = createHash("sha256")
    .update(JSON.stringify([server, auth, live]))
    .digest("hex");
  const have = lines.get(box.id);
  if (have?.imap.usable && have.key === key) return have;
  const waiting = opening.get(box.id);
  if (waiting) return waiting;
  have?.imap.close();
  const open = (async () => {
    const imap = await openImap(server, auth, { live });
    const line: Line = {
      imap,
      key,
      busy: 0,
      missed: false,
      // While we are at work it can be our own echo. One more look afterwards settles that.
      news: () => {
        if (line.busy) line.missed = true;
        else onNews();
      },
    };
    const { news } = line;
    imap.on("exists", news);
    imap.on("expunge", news);
    imap.on("flags", news);
    imap.on("close", () => {
      if (lines.get(box.id) !== line) return;
      lines.delete(box.id);
      // Nobody would tell us about new mail now, so the next look comes at once and opens another.
      if (live) onNews();
    });
    lines.set(box.id, line);
    return line;
  })();
  opening.set(box.id, open);
  try {
    return await open;
  } finally {
    opening.delete(box.id);
  }
}

export function closeLine(mailboxId: string) {
  const line = lines.get(mailboxId);
  lines.delete(mailboxId);
  line?.imap.close();
}
/** Lines of mailboxes that are no longer looked after, for example because the feature is off. */
export function closeLinesExcept(keep: Set<string>) {
  for (const id of [...lines.keys()]) if (!keep.has(id)) closeLine(id);
}
