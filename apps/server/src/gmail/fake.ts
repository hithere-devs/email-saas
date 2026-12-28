import {
  Budget,
  GmailClient,
  type GmailHistory,
  type GmailMessage,
  type GmailPart,
} from "./client";

const b64 = (text: string) => Buffer.from(text).toString("base64url");

type NewMail = {
  id?: string;
  threadId?: string;
  from?: string;
  to?: string;
  subject?: string;
  text?: string;
  labels?: string[];
  daysAgo?: number;
  headers?: Record<string, string>;
  payload?: GmailPart;
};

/** A small Gmail for tests. It keeps mail, labels and history, and answers like the real one. */
export class FakeGmail {
  messages = new Map<string, GmailMessage>();
  log: { id: number; event: GmailHistory }[] = [];
  requests: string[] = [];
  sent: { raw: string; threadId?: string }[] = [];
  oldestHistory = 0;
  address = "Sam@gmail.example";
  /** Runs before a request is answered. Return a response to answer differently. */
  before: (request: string) => Response | undefined = () => undefined;
  private counter = 100;

  deliver(mail: NewMail = {}) {
    const id = mail.id ?? `m${++this.counter}`;
    const threadId = mail.threadId ?? `t${id}`;
    const message: GmailMessage = {
      id,
      threadId,
      labelIds: mail.labels ?? ["INBOX", "UNREAD"],
      internalDate: String(Date.now() - 10_000 - (mail.daysAgo ?? 0) * 86_400_000 + this.counter),
      payload: {
        partId: "",
        mimeType: "text/plain",
        body: { data: b64(mail.text ?? "Hello"), size: 5 },
        ...mail.payload,
        headers: [
          { name: "From", value: mail.from ?? "Maya Chen <maya@x.example>" },
          { name: "To", value: mail.to ?? "Sam <sam@gmail.example>" },
          { name: "Subject", value: mail.subject ?? `Subject ${id}` },
          { name: "Message-ID", value: `<${id}@x.example>` },
          ...Object.entries(mail.headers ?? {}).map(([name, value]) => ({ name, value })),
          ...(mail.payload?.headers ?? []),
        ],
      },
    };
    this.messages.set(id, message);
    this.record({ messagesAdded: [{ message: { id, threadId } }] });
    return message;
  }

  relabel(ids: string[], add: string[], remove: string[]) {
    for (const id of ids) {
      const m = this.messages.get(id);
      if (!m) continue;
      const had = m.labelIds ?? [];
      const added = add.filter((l) => !had.includes(l));
      const gone = remove.filter((l) => had.includes(l));
      m.labelIds = [...had.filter((l) => !gone.includes(l)), ...added];
      const message = { id, threadId: m.threadId };
      if (added.length) this.record({ labelsAdded: [{ message, labelIds: added }] });
      if (gone.length) this.record({ labelsRemoved: [{ message, labelIds: gone }] });
    }
  }

  erase(id: string) {
    const m = this.messages.get(id);
    this.messages.delete(id);
    if (m) this.record({ messagesDeleted: [{ message: { id, threadId: m.threadId } }] });
  }

  labels = (id: string) => this.messages.get(id)?.labelIds ?? [];
  count = (part: string) => this.requests.filter((r) => r.includes(part)).length;
  get historyId() {
    return String(this.log.length + 1);
  }
  private record(event: GmailHistory) {
    this.log.push({ id: this.log.length + 2, event });
  }

  client = (budget = new Budget(1_000_000)) =>
    new GmailClient({
      token: async () => "token",
      budget,
      pause: 1,
      fetch: (async (input: string | URL | Request, init?: RequestInit) =>
        this.answer(new URL(String(input)), init)) as typeof fetch,
    });

  answer(url: URL, init?: RequestInit): Response {
    const path = url.pathname.replace(/^\/(upload\/)?gmail\/v1\/users\/me\//, "");
    const request = `${init?.method ?? "GET"} ${path}${url.search}`;
    this.requests.push(request);
    const other = this.before(request);
    if (other) return other;
    const notFound = Response.json({ error: { message: "Not found" } }, { status: 404 });
    const uploaded = path === "messages/send" ? Buffer.from(init?.body as Uint8Array) : null;
    const body = init?.body && !uploaded ? JSON.parse(String(init.body)) : null;
    const byThread = (id: string) => [...this.messages.values()].filter((m) => m.threadId === id);

    if (path === "profile")
      return Response.json({ emailAddress: this.address, historyId: this.historyId });
    if (path === "threads") {
      const q = url.searchParams.get("q") ?? "";
      const days = Number(q.match(/newer_than:(\d+)d/)?.[1] ?? 9999);
      const newest = new Map<string, number>();
      for (const m of this.messages.values()) {
        const labels = m.labelIds ?? [];
        const at = Number(m.internalDate);
        if (at < Date.now() - days * 86_400_000) continue;
        if (q.includes("in:inbox") && !labels.includes("INBOX")) continue;
        if (labels.some((l) => ["SPAM", "TRASH", "DRAFT"].includes(l))) continue;
        newest.set(m.threadId, Math.max(at, newest.get(m.threadId) ?? 0));
      }
      const all = [...newest].sort((a, b) => b[1] - a[1]).map(([id]) => ({ id }));
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const size = Number(url.searchParams.get("maxResults"));
      return Response.json({
        threads: all.slice(start, start + size),
        ...(all.length > start + size && { nextPageToken: String(start + size) }),
      });
    }
    if (path.startsWith("threads/")) {
      const id = path.slice(8);
      const messages = byThread(id);
      return messages.length ? Response.json({ id, messages }) : notFound;
    }
    if (path === "history") {
      const start = Number(url.searchParams.get("startHistoryId"));
      if (start < this.oldestHistory) return notFound;
      return Response.json({
        history: this.log.filter((l) => l.id > start).map((l) => l.event),
        historyId: this.historyId,
      });
    }
    if (path === "messages/batchModify") {
      this.relabel(body.ids, body.addLabelIds, body.removeLabelIds);
      return new Response(null, { status: 204 });
    }
    if (path === "messages/send") {
      const [, meta = "{}", ...rest] = (uploaded?.toString("latin1") ?? "").split(
        /\r\n\r\n(?=\{)|(?<=\})\r\n--[^\r]+\r\nContent-Type: message\/rfc822\r\n\r\n/,
      );
      const { threadId } = JSON.parse(meta) as { threadId?: string };
      this.sent.push({ raw: rest.join(""), threadId });
      const message = this.deliver({
        threadId,
        labels: ["SENT"],
        from: "Sam <sam@gmail.example>",
        to: "Maya Chen <maya@x.example>",
        text: "From Gmail's copy",
      });
      return Response.json({ id: message.id, threadId: message.threadId, labelIds: ["SENT"] });
    }
    const file = path.match(/^messages\/([^/]+)\/attachments\/(.+)$/);
    if (file) return Response.json({ data: b64(`file ${file[2]}`) });
    const one = this.messages.get(path.replace("messages/", ""));
    return one ? Response.json(one) : notFound;
  }
}
