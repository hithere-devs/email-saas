import { AccessEnded } from "../mail/service";

/** The parts of Gmail's API this app uses. */

export type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
};
export type GmailMessage = {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailPart;
};
type Ref = { message: { id: string; threadId: string } };
export type GmailHistory = {
  messagesAdded?: Ref[];
  messagesDeleted?: Ref[];
  labelsAdded?: (Ref & { labelIds: string[] })[];
  labelsRemoved?: (Ref & { labelIds: string[] })[];
};

export class GmailError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}
/** Google no longer accepts our access. Only the person can fix that, by signing in again. */
export class AccessLost extends AccessEnded {
  constructor() {
    super("Gmail access has ended. Connect Gmail again to continue.");
  }
}

/** Google allows 6,000 units a minute for each person. Some are kept back for sending. */
const UNITS_PER_MINUTE = 5000;
const COST = {
  profile: 1,
  history: 2,
  listThreads: 10,
  thread: 120,
  message: 60,
  batchModify: 50,
  send: 100,
  attachment: 20,
};

/** Counts what one mailbox spent in the last minute. */
export class Budget {
  private spent: { at: number; units: number }[] = [];
  constructor(private limit = UNITS_PER_MINUTE) {}
  left(now = Date.now()) {
    this.spent = this.spent.filter((s) => s.at > now - 60_000);
    return this.limit - this.spent.reduce((sum, s) => sum + s.units, 0);
  }
  spend(units: number) {
    this.spent.push({ at: Date.now(), units });
  }
}

type Options = {
  token: () => Promise<string>;
  fetch?: typeof fetch;
  budget?: Budget;
  /** First pause before trying again, in milliseconds. */
  pause?: number;
};

export class GmailClient {
  readonly budget: Budget;
  constructor(private options: Options) {
    this.budget = options.budget ?? new Budget();
  }

  private async call<T>(
    cost: number,
    path: string,
    init: { method?: string; body?: unknown; raw?: { type: string; data: Uint8Array } } = {},
    /** Sending is never repeated by itself, because the first try may have worked. */
    tries = 4,
  ): Promise<T> {
    const request = this.options.fetch ?? fetch;
    for (let attempt = 1; ; attempt++) {
      this.budget.spend(cost);
      let response: Response;
      try {
        response = await request(
          `https://gmail.googleapis.com/${init.raw ? "upload/" : ""}gmail/v1/users/me/${path}`,
          {
            method: init.method ?? "GET",
            headers: {
              Authorization: `Bearer ${await this.options.token()}`,
              ...(init.body !== undefined && { "Content-Type": "application/json" }),
              ...(init.raw && { "Content-Type": init.raw.type }),
            },
            body: init.raw
              ? (init.raw.data as Uint8Array<ArrayBuffer>)
              : init.body === undefined
                ? undefined
                : JSON.stringify(init.body),
            signal: AbortSignal.timeout(init.raw ? 180_000 : 30_000),
          },
        );
      } catch (error) {
        if (error instanceof AccessLost || attempt >= tries) throw error;
        await this.rest(attempt);
        continue;
      }
      if (response.ok) {
        const text = await response.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      const detail = (await response.json().catch(() => null)) as {
        error?: { message?: string; errors?: { reason?: string }[] };
      } | null;
      const reason = detail?.error?.errors?.[0]?.reason ?? "";
      if (response.status === 401) throw new AccessLost();
      const busy =
        response.status === 429 ||
        response.status >= 500 ||
        (response.status === 403 && /rateLimit|quota/i.test(reason));
      if (!busy || attempt >= tries)
        throw new GmailError(
          response.status,
          reason,
          detail?.error?.message ?? `Gmail answered with ${response.status}.`,
        );
      await this.rest(attempt, Number(response.headers.get("retry-after")));
    }
  }

  private rest(attempt: number, seconds = 0) {
    const wait = seconds
      ? Math.min(seconds, 60) * 1000
      : (this.options.pause ?? 1000) * 2 ** (attempt - 1) * (1 + Math.random() / 2);
    return new Promise((resolve) => setTimeout(resolve, wait));
  }

  profile() {
    return this.call<{ emailAddress: string; historyId: string }>(COST.profile, "profile");
  }
  listThreads(query: string, pageToken?: string | null, maxResults = 100) {
    const params = new URLSearchParams({ q: query, maxResults: String(maxResults) });
    // Left out by Gmail unless it is asked for in so many words.
    if (/(^|\s)in:spam/.test(query)) params.set("includeSpamTrash", "true");
    if (pageToken) params.set("pageToken", pageToken);
    return this.call<{ threads?: { id: string }[]; nextPageToken?: string }>(
      COST.listThreads,
      `threads?${params}`,
    );
  }
  thread(id: string) {
    return this.call<{ id: string; messages?: GmailMessage[] }>(
      COST.thread,
      `threads/${encodeURIComponent(id)}?format=full`,
    );
  }
  message(id: string) {
    return this.call<GmailMessage>(COST.message, `messages/${encodeURIComponent(id)}?format=full`);
  }
  history(startHistoryId: string, pageToken?: string) {
    const params = new URLSearchParams({ startHistoryId, maxResults: "500" });
    if (pageToken) params.set("pageToken", pageToken);
    return this.call<{ history?: GmailHistory[]; nextPageToken?: string; historyId: string }>(
      COST.history,
      `history?${params}`,
    );
  }
  changeLabels(ids: string[], add: string[], remove: string[]) {
    return this.call<void>(COST.batchModify, "messages/batchModify", {
      method: "POST",
      body: { ids, addLabelIds: add, removeLabelIds: remove },
    });
  }
  /** Uploaded as one request with two parts, which is how Gmail takes mail with large files. */
  send(mail: Uint8Array, threadId?: string | null) {
    const boundary = `hithere-${crypto.randomUUID()}`;
    const data = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(threadId ? { threadId } : {})}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`,
      ),
      mail,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    return this.call<{ id: string; threadId: string; labelIds?: string[] }>(
      COST.send,
      "messages/send?uploadType=multipart",
      { method: "POST", raw: { type: `multipart/related; boundary=${boundary}`, data } },
      1,
    );
  }
  attachment(messageId: string, attachmentId: string) {
    return this.call<{ data: string }>(
      COST.attachment,
      `messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    );
  }
}
