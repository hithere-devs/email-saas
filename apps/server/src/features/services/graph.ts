import { AccessEnded } from "../../mail/service";

/** The parts of Microsoft Graph this app uses. */

export type GraphPerson = { emailAddress?: { name?: string; address?: string } };
export type GraphMail = {
  id: string;
  subject?: string;
  body?: { contentType: "html" | "text"; content: string };
  from?: GraphPerson;
  sender?: GraphPerson;
  toRecipients?: GraphPerson[];
  ccRecipients?: GraphPerson[];
  receivedDateTime?: string;
  sentDateTime?: string;
  conversationId?: string;
  internetMessageId?: string;
  /** Only there for mail that was received. */
  internetMessageHeaders?: { name: string; value: string }[];
  hasAttachments?: boolean;
  isRead?: boolean;
  isDraft?: boolean;
  flag?: { flagStatus?: "notFlagged" | "flagged" | "complete" };
  parentFolderId?: string;
  "@removed"?: { reason: string };
};
export type GraphFile = {
  "@odata.type"?: string;
  id: string;
  name?: string;
  contentType?: string | null;
  size?: number;
  isInline?: boolean;
  contentId?: string | null;
};
export type GraphFolder = {
  id: string;
  displayName: string;
  childFolderCount?: number;
  isHidden?: boolean;
};
type Page<T> = { value: T[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
/** Microsoft no longer accepts our access. Only the person can fix that, by signing in again. */
export class OutlookLost extends AccessEnded {
  constructor() {
    super("Outlook access has ended. Connect Outlook again to continue.");
  }
}

const HOME = "https://graph.microsoft.com/v1.0/";
/** Microsoft answers four requests at a time for each mailbox. One is kept free for sending. */
const AT_ONCE = 3;
const MAIL = [
  "subject",
  "body",
  "from",
  "sender",
  "toRecipients",
  "ccRecipients",
  "receivedDateTime",
  "sentDateTime",
  "conversationId",
  "internetMessageId",
  "internetMessageHeaders",
  "hasAttachments",
  "isRead",
  "isDraft",
  "flag",
  "parentFolderId",
].join(",");
const STATE = "isRead,isDraft,flag,receivedDateTime,parentFolderId";
/** Larger files go up in pieces. */
const ONE_GO = 3 * 1024 * 1024;
const PIECE = 12 * 320 * 1024;

export class GraphClient {
  private running = 0;
  private queue: (() => void)[] = [];
  /** Set while Microsoft asked us to slow down. */
  slowUntil = 0;

  constructor(
    private options: { token: () => Promise<string>; fetch?: typeof fetch; pause?: number },
  ) {}

  /** Waits for a turn, so there are never more requests at once than allowed. */
  private async turn<T>(run: () => Promise<T>): Promise<T> {
    if (this.running >= AT_ONCE) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.running++;
    try {
      return await run();
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }

  private async call<T>(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      prefer?: string;
      as?: "json" | "bytes";
      /** Sending is never repeated by itself, because the first try may have worked. */
      tries?: number;
    } = {},
  ): Promise<T> {
    // Addresses to go on with come from Microsoft. The token only ever goes there.
    const url = path.startsWith("https:") ? path : HOME + path;
    if (!url.startsWith(HOME)) throw new Error("Microsoft gave an address that is not its own.");
    const request = this.options.fetch ?? fetch;
    const { tries = 4, as = "json" } = init;
    for (let attempt = 1; ; attempt++) {
      const slow = this.slowUntil - Date.now();
      if (slow > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(slow, 60_000)));
      let response: Response;
      try {
        response = await this.turn(async () =>
          request(url, {
            method: init.method ?? "GET",
            headers: {
              Authorization: `Bearer ${await this.options.token()}`,
              // With these, a message keeps its ID when it is moved.
              Prefer: ['IdType="ImmutableId"', init.prefer].filter(Boolean).join(", "),
              ...(init.body !== undefined && { "Content-Type": "application/json" }),
            },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
            signal: AbortSignal.timeout(60_000),
          }),
        );
      } catch (error) {
        if (error instanceof AccessEnded || attempt >= tries) throw error;
        await this.rest(attempt);
        continue;
      }
      if (response.ok) {
        if (as === "bytes") return Buffer.from(await response.arrayBuffer()) as T;
        const text = await response.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      const detail = (await response.json().catch(() => null)) as {
        error?: { code?: string; message?: string };
      } | null;
      if (response.status === 401) throw new OutlookLost();
      const busy = [429, 502, 503, 504].includes(response.status) || response.status === 500;
      const wait = Number(response.headers.get("retry-after"));
      if (response.status === 429) this.slowUntil = Date.now() + (wait || 10) * this.second;
      if (!busy || attempt >= tries)
        throw new GraphError(
          response.status,
          detail?.error?.code ?? "",
          detail?.error?.message ?? `Outlook answered with ${response.status}.`,
        );
      await this.rest(attempt, wait);
    }
  }
  /** Shorter in tests. */
  private get second() {
    return this.options.pause ?? 1000;
  }
  private rest(attempt: number, seconds = 0) {
    const wait = seconds
      ? Math.min(seconds, 120) * this.second
      : this.second * 2 ** (attempt - 1) * (1 + Math.random() / 2);
    return new Promise((resolve) => setTimeout(resolve, wait));
  }

  me() {
    return this.call<{ mail?: string | null; userPrincipalName?: string; displayName?: string }>(
      "me?$select=mail,userPrincipalName,displayName",
    );
  }
  /** Null when this mailbox has no such folder, as some have no archive. */
  async known(name: "inbox" | "sentitems" | "deleteditems" | "junkemail" | "drafts" | "archive") {
    try {
      return (await this.call<{ id: string }>(`me/mailFolders/${name}?$select=id`)).id;
    } catch (error) {
      if (error instanceof GraphError && error.status === 404) return null;
      throw error;
    }
  }
  async folders(parent?: string): Promise<GraphFolder[]> {
    const found: GraphFolder[] = [];
    let next: string | undefined =
      `me/mailFolders${parent ? `/${encodeURIComponent(parent)}/childFolders` : ""}?$top=100&$select=id,displayName,childFolderCount,isHidden`;
    while (next) {
      const page: Page<GraphFolder> = await this.call(next);
      found.push(...page.value);
      next = page["@odata.nextLink"];
    }
    return found;
  }
  createFolder(displayName: string) {
    return this.call<GraphFolder>("me/mailFolders", { method: "POST", body: { displayName } });
  }
  /** What changed in a folder. Starts with everything since a date, newest first. */
  changes(folder: string, since: Date, link?: string) {
    return this.call<Page<GraphMail>>(
      link ??
        `me/mailFolders/${encodeURIComponent(folder)}/messages/delta?$select=${STATE}&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString().slice(0, 19)}Z`)}&$orderby=${encodeURIComponent("receivedDateTime desc")}`,
      { prefer: "odata.maxpagesize=200" },
    );
  }
  /** The best matches among all mail there, whatever its age. */
  async search(words: string, limit: number) {
    const page = await this.call<Page<GraphMail>>(
      `me/messages?$top=${limit}&$select=id,${STATE}&$search=${encodeURIComponent(`"${words.replace(/["\\]/g, " ")}"`)}`,
    );
    return page.value;
  }
  message(id: string, only = MAIL) {
    return this.call<GraphMail>(`me/messages/${encodeURIComponent(id)}?$select=${only}`);
  }
  /** The whole message the way it travelled. Only needed for failure reports. */
  raw(id: string) {
    return this.call<Buffer>(`me/messages/${encodeURIComponent(id)}/$value`, { as: "bytes" });
  }
  async files(id: string) {
    const page = await this.call<Page<GraphFile>>(
      `me/messages/${encodeURIComponent(id)}/attachments?$select=id,name,contentType,size,isInline,microsoft.graph.fileAttachment/contentId`,
    );
    return page.value;
  }
  file(id: string, file: string) {
    return this.call<Buffer>(
      `me/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(file)}/$value`,
      { as: "bytes" },
    );
  }
  update(id: string, patch: object) {
    return this.call<GraphMail>(`me/messages/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: patch,
    });
  }
  move(id: string, destinationId: string) {
    return this.call<GraphMail>(`me/messages/${encodeURIComponent(id)}/move`, {
      method: "POST",
      body: { destinationId },
    });
  }

  /** An empty answer to a message. Outlook gives it the headers that keep a conversation together. */
  reply(id: string) {
    return this.call<GraphMail>(`me/messages/${encodeURIComponent(id)}/createReply`, {
      method: "POST",
      body: {},
      tries: 2,
    });
  }
  draft(mail: object) {
    return this.call<GraphMail>("me/messages", { method: "POST", body: mail, tries: 2 });
  }
  remove(id: string) {
    return this.call<void>(`me/messages/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  async attach(id: string, file: { name: string; mimeType: string; data: Buffer }) {
    const path = `me/messages/${encodeURIComponent(id)}/attachments`;
    if (file.data.length < ONE_GO)
      return void (await this.call(path, {
        method: "POST",
        body: {
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: file.name,
          contentType: file.mimeType,
          contentBytes: file.data.toString("base64"),
        },
      }));
    const { uploadUrl } = await this.call<{ uploadUrl: string }>(`${path}/createUploadSession`, {
      method: "POST",
      body: {
        AttachmentItem: {
          attachmentType: "file",
          name: file.name,
          size: file.data.length,
          contentType: file.mimeType,
        },
      },
    });
    const { protocol, hostname } = new URL(uploadUrl);
    if (protocol !== "https:" || !/\.(office|office365|microsoft|live)\.com$/.test(hostname))
      throw new Error("Outlook gave an address for files that is not its own.");
    for (let from = 0; from < file.data.length; from += PIECE) {
      const piece = file.data.subarray(from, from + PIECE);
      await this.upload(uploadUrl, piece, from, file.data.length);
    }
  }
  /** The address itself is the permission, so no token goes along. */
  private async upload(url: string, piece: Buffer, from: number, total: number) {
    const request = this.options.fetch ?? fetch;
    for (let attempt = 1; ; attempt++) {
      const response = await this.turn(() =>
        request(url, {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Range": `bytes ${from}-${from + piece.length - 1}/${total}`,
          },
          body: new Uint8Array(piece),
          signal: AbortSignal.timeout(180_000),
        }),
      ).catch((error) => {
        if (attempt >= 4) throw error;
        return null;
      });
      if (response?.ok) return;
      if (response && response.status < 500 && response.status !== 429)
        throw new GraphError(response.status, "", "Outlook did not take the attached file.");
      if (attempt >= 4) throw new GraphError(response?.status ?? 0, "", "Outlook is busy.");
      await this.rest(attempt, Number(response?.headers.get("retry-after")));
    }
  }
  send(id: string) {
    return this.call<void>(`me/messages/${encodeURIComponent(id)}/send`, {
      method: "POST",
      tries: 1,
    });
  }
}
