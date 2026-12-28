import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { ImapFlow } from "imapflow";
import { SMTPServer } from "smtp-server";
import type { Servers } from "../../db/schema";

type Raw = { uid: number; flags: string[]; raw: string };
type Hoodiecrow = {
  listen: (port: number, done: () => void) => void;
  close: (done: () => void) => void;
  address: () => AddressInfo;
  getMailbox: (path: string) => { messages: Raw[]; uidvalidity: number; uidnext: number } | null;
  appendMessage: (path: string, flags: string[], date: Date, raw: string) => { message: Raw };
};
const hoodiecrow = createRequire(import.meta.url)("hoodiecrow-imap") as (
  options: object,
) => Hoodiecrow;

/** What a current server can do, and one from long ago. */
export const modern = [
  "ENABLE",
  "CONDSTORE",
  "IDLE",
  "MOVE",
  "UIDPLUS",
  "SPECIAL-USE",
  "ID",
  "UNSELECT",
];
export const old: string[] = [];

type NewMail = {
  id?: string | null;
  from?: string;
  to?: string;
  subject?: string;
  text?: string;
  headers?: Record<string, string>;
  raw?: string;
  daysAgo?: number;
  flags?: string[];
};

/** A real, small mail service for tests: IMAP and SMTP over TLS, with nothing kept. */
export class FakeMail {
  password = "app-password";
  sent: { from: string; to: string[]; raw: string }[] = [];
  /** Addresses that the outgoing server refuses. */
  refuse = new Set<string>();
  private counter = 0;
  private constructor(
    private imap: Hoodiecrow,
    private smtp: SMTPServer,
  ) {}

  static async start(plugins = modern) {
    let fake: FakeMail;
    const imap = hoodiecrow({
      plugins,
      secureConnection: true,
      users: { "sam@mail.example": { password: "app-password" } },
      storage: {
        INBOX: {},
        "": {
          separator: "/",
          folders: {
            Sent: { "special-use": "\\Sent" },
            Drafts: { "special-use": "\\Drafts" },
            Trash: { "special-use": "\\Trash" },
            Junk: { "special-use": "\\Junk" },
            Archive: { "special-use": "\\Archive" },
            Projects: {},
          },
        },
      },
    });
    const smtp = new SMTPServer({
      secure: true,
      onAuth: ({ username, password }, _session, done) =>
        username === "sam@mail.example" && password === fake.password
          ? done(null, { user: username })
          : done(Object.assign(new Error("Authentication failed"), { responseCode: 535 })),
      onRcptTo: ({ address }, _session, done) =>
        fake.refuse.has(address)
          ? done(Object.assign(new Error("5.1.1 No such user here"), { responseCode: 550 }))
          : done(),
      onData: (stream, session, done) => {
        const parts: Buffer[] = [];
        stream.on("data", (part: Buffer) => parts.push(part));
        stream.on("end", () => {
          const { mailFrom, rcptTo } = session.envelope;
          fake.sent.push({
            from: mailFrom ? mailFrom.address : "",
            to: rcptTo.map((r) => r.address),
            raw: Buffer.concat(parts).toString(),
          });
          done();
        });
      },
    });
    // Clients that hang up without saying goodbye are no concern here.
    smtp.on("error", () => {});
    await new Promise<void>((resolve) => imap.listen(0, resolve));
    await new Promise<void>((resolve) => smtp.listen(0, () => resolve()));
    fake = new FakeMail(imap, smtp);
    return fake;
  }
  get servers(): Servers {
    return {
      imap: { host: "localhost", port: this.imap.address().port, tls: "tls" },
      smtp: {
        host: "localhost",
        port: (this.smtp.server.address() as AddressInfo).port,
        tls: "tls",
      },
    };
  }
  async stop() {
    await new Promise<void>((resolve) => this.smtp.close(() => resolve()));
    await Promise.race([
      new Promise<void>((resolve) => this.imap.close(resolve)),
      new Promise((resolve) => setTimeout(resolve, 200)),
    ]);
  }

  deliver(mail: NewMail = {}, folder = "INBOX") {
    const id = mail.id === undefined ? `<m${++this.counter}@x.example>` : mail.id;
    const date = new Date(Date.now() - 60_000 - (mail.daysAgo ?? 0) * 86_400_000 + this.counter);
    const headers = {
      From: mail.from ?? "Maya Chen <maya@x.example>",
      To: mail.to ?? "Sam <sam@mail.example>",
      Subject: mail.subject ?? "Hello",
      Date: date.toUTCString(),
      ...(id && { "Message-ID": id }),
      ...(!mail.raw && { "Content-Type": "text/plain; charset=utf-8" }),
      ...mail.headers,
    };
    const top = Object.entries(headers)
      .map(([name, value]) => `${name}: ${value}`)
      .join("\r\n");
    const raw = mail.raw ? `${top}\r\n${mail.raw}` : `${top}\r\n\r\n${mail.text ?? "Hello there"}`;
    const { message } = this.imap.appendMessage(folder, mail.flags ?? [], date, raw);
    return { id, uid: message.uid };
  }
  /** Subjects or IDs in a folder, with what is noted on them. */
  list(folder: string) {
    return (this.imap.getMailbox(folder)?.messages ?? []).map((m) => ({
      id: m.raw.match(/^message-id: (.*)$/im)?.[1]?.trim() ?? null,
      seen: m.flags.includes("\\Seen"),
      starred: m.flags.includes("\\Flagged"),
      raw: m.raw,
    }));
  }
  /** What a server does after it lost its files: every message gets a new number. */
  renumber(folder: string) {
    const box = this.imap.getMailbox(folder);
    if (!box) return;
    box.uidvalidity += 1000;
    box.messages.reverse();
    for (const message of box.messages) message.uid = box.uidnext++;
    box.messages.sort((a, b) => a.uid - b.uid);
  }
  /** The person's other mail app. */
  async elsewhere<T>(run: (client: ImapFlow) => Promise<T>) {
    const { port } = this.servers.imap;
    const client = new ImapFlow({
      host: "localhost",
      port,
      secure: true,
      auth: { user: "sam@mail.example", pass: this.password },
      logger: false,
      tls: { rejectUnauthorized: false },
    });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.logout();
    }
  }
}
