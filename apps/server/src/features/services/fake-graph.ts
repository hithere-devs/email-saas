import { GraphClient, type GraphMail } from "./graph";

type Folder = { id: string; displayName: string; parent?: string };
type Kept = GraphMail & { files: { id: string; name: string; data: string; contentId?: string }[] };
type NewMail = {
  id?: string;
  from?: string;
  to?: string[];
  subject?: string;
  html?: string;
  conversation?: string;
  folder?: string;
  read?: boolean;
  flagged?: boolean;
  daysAgo?: number;
  headers?: Record<string, string>;
  files?: { name: string; data: string; contentId?: string }[];
  raw?: string;
};
const HOME = "https://graph.microsoft.com/v1.0/";
const person = (address: string) => ({ emailAddress: { name: address.split("@")[0], address } });

/** A small Outlook for tests. It keeps mail and folders, and answers like the real one. */
export class FakeGraph {
  address = "Sam@outlook.example";
  folders: Folder[] = [
    { id: "f-inbox", displayName: "Inbox" },
    { id: "f-sent", displayName: "Sent Items" },
    { id: "f-trash", displayName: "Deleted Items" },
    { id: "f-junk", displayName: "Junk Email" },
    { id: "f-drafts", displayName: "Drafts" },
    { id: "f-archive", displayName: "Archive" },
    { id: "f-clients", displayName: "Clients" },
    { id: "f-acme", displayName: "Acme", parent: "f-clients" },
  ];
  mails = new Map<string, Kept>();
  raws = new Map<string, string>();
  requests: string[] = [];
  uploaded: { range: string; size: number; token: boolean }[] = [];
  /** Everything that happened, for asking what changed. */
  log: { at: number; folder: string; id: string; left: boolean }[] = [];
  oldest = 0;
  before: (request: string) => Response | undefined = () => undefined;
  private counter = 0;

  deliver(mail: NewMail = {}) {
    const id = mail.id ?? `g${++this.counter}`;
    const at = new Date(Date.now() - 60_000 - (mail.daysAgo ?? 0) * 86_400_000 + this.counter);
    const folder = mail.folder ?? "f-inbox";
    this.mails.set(id, {
      id,
      subject: mail.subject ?? `Subject ${id}`,
      body: { contentType: "html", content: mail.html ?? "<p>Hello</p>" },
      from: person(mail.from ?? "maya@x.example"),
      toRecipients: (mail.to ?? ["sam@outlook.example"]).map(person),
      ccRecipients: [],
      receivedDateTime: at.toISOString(),
      sentDateTime: at.toISOString(),
      conversationId: mail.conversation ?? `c-${id}`,
      internetMessageId: `<${id}@x.example>`,
      internetMessageHeaders: Object.entries(mail.headers ?? {}).map(([name, value]) => ({
        name,
        value,
      })),
      hasAttachments: Boolean(mail.files?.some((f) => !f.contentId)),
      isRead: mail.read ?? false,
      isDraft: folder === "f-drafts",
      flag: { flagStatus: mail.flagged ? "flagged" : "notFlagged" },
      parentFolderId: folder,
      files: (mail.files ?? []).map((f, i) => ({ id: `${id}-file${i}`, ...f })),
    });
    if (mail.raw) this.raws.set(id, mail.raw);
    this.note(folder, id);
    return id;
  }
  private note(folder: string, id: string, left = false) {
    this.log.push({ at: this.log.length + 1, folder, id, left });
  }
  move(id: string, folder: string) {
    const mail = this.mails.get(id);
    if (!mail?.parentFolderId) return;
    this.note(mail.parentFolderId, id, true);
    mail.parentFolderId = folder;
    this.note(folder, id);
  }
  change(id: string, patch: Partial<GraphMail>) {
    const mail = this.mails.get(id);
    if (!mail?.parentFolderId) return;
    Object.assign(mail, patch);
    this.note(mail.parentFolderId, id);
  }
  erase(id: string) {
    const folder = this.mails.get(id)?.parentFolderId;
    this.mails.delete(id);
    if (folder) this.note(folder, id, true);
  }
  in = (folder: string) =>
    [...this.mails.values()].filter((m) => m.parentFolderId === folder).map((m) => m.id);
  count = (part: string) => this.requests.filter((r) => r.includes(part)).length;

  client = () =>
    new GraphClient({
      token: async () => "token",
      pause: 1,
      fetch: (async (input: string | URL | Request, init?: RequestInit) =>
        this.answer(new URL(String(input)), init)) as typeof fetch,
    });

  answer(url: URL, init?: RequestInit): Response {
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (url.hostname === "outlook.office.com") {
      const piece = init?.body as Uint8Array;
      this.uploaded.push({
        range: headers.get("content-range") ?? "",
        size: piece.length,
        token: headers.has("authorization"),
      });
      const mail = this.mails.get(url.searchParams.get("mail") ?? "");
      const [, to = 0, total = 0] =
        (headers.get("content-range") ?? "").match(/-(\d+)\/(\d+)/)?.map(Number) ?? [];
      if (to + 1 < total) return Response.json({});
      mail?.files.push({ id: "big", name: url.searchParams.get("name") ?? "", data: "" });
      return new Response(null, { status: 201 });
    }
    const path = url.pathname.replace("/v1.0/", "");
    const request = `${method} ${decodeURIComponent(path)}`;
    this.requests.push(request);
    const other = this.before(request);
    if (other) return other;
    if (!headers.get("prefer")?.includes("ImmutableId"))
      return Response.json({ error: { code: "TestNeedsImmutableIds" } }, { status: 400 });
    const missing = Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 });
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const parts = path.split("/").map(decodeURIComponent).slice(1);

    if (!parts.length) return Response.json({ mail: this.address, displayName: "Sam Rivera" });
    if (parts[0] === "mailFolders") return this.answerFolder(parts, url, method, body) ?? missing;
    if (parts.length === 1 && method === "POST") return this.draft(body);
    if (parts.length === 1) {
      const words = (url.searchParams.get("$search") ?? "").replaceAll('"', "").toLowerCase();
      return Response.json({
        value: [...this.mails.values()]
          .filter((m) => `${m.subject} ${m.body?.content}`.toLowerCase().includes(words))
          .slice(0, Number(url.searchParams.get("$top")))
          .map(({ files: _, ...m }) => m),
      });
    }
    const mail = this.mails.get(parts[1] ?? "");
    if (!mail) return missing;
    const [, id = "", action, file, value] = parts;
    if (!action && method === "GET") return Response.json({ ...mail, files: undefined });
    if (!action && method === "PATCH") {
      this.change(id, body);
      return Response.json(mail);
    }
    if (!action && method === "DELETE") {
      this.erase(id);
      return new Response(null, { status: 204 });
    }
    if (action === "$value") return new Response(this.raws.get(id) ?? "");
    if (action === "move") {
      this.move(id, body.destinationId);
      return Response.json(mail);
    }
    if (action === "createReply")
      return this.draft({ subject: `RE: ${mail.subject}` }, mail.conversationId, [
        { name: "In-Reply-To", value: mail.internetMessageId ?? "" },
      ]);
    if (action === "send") {
      Object.assign(mail, { isDraft: false, isRead: true });
      this.move(id, "f-sent");
      return new Response(null, { status: 202 });
    }
    if (action === "attachments") {
      if (file === "createUploadSession")
        return Response.json({
          uploadUrl: `https://outlook.office.com/up?mail=${id}&name=${body.AttachmentItem.name}`,
        });
      if (method === "POST") {
        mail.files.push({ id: `${id}-new`, name: body.name, data: body.contentBytes });
        return Response.json({}, { status: 201 });
      }
      const found = mail.files.find((f) => f.id === file);
      if (value) return found ? new Response(found.data) : missing;
      return Response.json({
        value: mail.files.map((f) => ({
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: f.id,
          name: f.name,
          contentType: f.contentId ? "image/png" : "application/pdf",
          size: f.data.length,
          isInline: Boolean(f.contentId),
          contentId: f.contentId ?? null,
        })),
      });
    }
    return missing;
  }

  private draft(body: Partial<GraphMail>, conversation?: string, headers = [] as object[]) {
    const id = this.deliver({ folder: "f-drafts", conversation, read: true });
    const mail = this.mails.get(id) as Kept;
    Object.assign(mail, body, { from: person("sam@outlook.example"), sent: headers });
    return Response.json(mail, { status: 201 });
  }

  private answerFolder(parts: string[], url: URL, method: string, body: { displayName?: string }) {
    const [, id, action, delta] = parts;
    if (!id && method === "POST") {
      const made = { id: `f-${body.displayName}`, displayName: body.displayName ?? "" };
      this.folders.push(made);
      return Response.json(made);
    }
    const shown = (f: Folder) => ({
      ...f,
      childFolderCount: this.folders.filter((c) => c.parent === f.id).length,
      isHidden: false,
    });
    if (!id) return Response.json({ value: this.folders.filter((f) => !f.parent).map(shown) });
    const names: Record<string, string> = {
      inbox: "f-inbox",
      sentitems: "f-sent",
      deleteditems: "f-trash",
      junkemail: "f-junk",
      drafts: "f-drafts",
      archive: "f-archive",
    };
    const folder = this.folders.find((f) => f.id === (names[id] ?? id));
    if (!folder) return null;
    if (action === "childFolders")
      return Response.json({
        value: this.folders.filter((f) => f.parent === folder.id).map(shown),
      });
    if (action !== "messages" || delta !== "delta") return Response.json({ id: folder.id });

    const base = `${HOME}me/mailFolders/${folder.id}/messages/delta`;
    const state = (m: Kept) => ({
      id: m.id,
      isRead: m.isRead,
      isDraft: m.isDraft,
      flag: m.flag,
      receivedDateTime: m.receivedDateTime,
      parentFolderId: m.parentFolderId,
    });
    const token = url.searchParams.get("$deltatoken");
    const now = `${base}?$deltatoken=${this.log.length}`;
    if (token) {
      if (Number(token) < this.oldest)
        return Response.json({ error: { code: "syncStateNotFound" } }, { status: 410 });
      const last = new Map<string, boolean>();
      for (const event of this.log)
        if (event.at > Number(token) && event.folder === folder.id) last.set(event.id, event.left);
      return Response.json({
        value: [...last].flatMap(([mailId, left]): object[] => {
          const mail = this.mails.get(mailId);
          if (left || !mail) return [{ id: mailId, "@removed": { reason: "deleted" } }];
          return [state(mail)];
        }),
        "@odata.deltaLink": now,
      });
    }
    const since = Date.parse(url.searchParams.get("$filter")?.split(" ge ")[1] ?? "");
    const all = [...this.mails.values()]
      .filter((m) => m.parentFolderId === folder.id)
      .filter((m) => Number.isNaN(since) || Date.parse(m.receivedDateTime ?? "") >= since)
      .sort((a, b) => ((a.receivedDateTime ?? "") < (b.receivedDateTime ?? "") ? 1 : -1));
    // Two at a time, so going on to the next page is tried as well.
    const skip = Number(url.searchParams.get("$skiptoken") ?? 0);
    const rest = `$filter=${encodeURIComponent(url.searchParams.get("$filter") ?? "")}`;
    return Response.json({
      value: all.slice(skip, skip + 2).map(state),
      ...(all.length > skip + 2
        ? { "@odata.nextLink": `${base}?${rest}&$skiptoken=${skip + 2}` }
        : { "@odata.deltaLink": now }),
    });
  }
}
