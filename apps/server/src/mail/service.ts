import type { Db } from "../db";
import type { mailbox } from "../db/schema";
import type { MailProvider } from "./providers";

export type Mailbox = typeof mailbox.$inferSelect;

/**
 * What a message is at the mail service, in Gmail's words, because they say it well: INBOX, UNREAD,
 * STARRED, TRASH, SENT. Services with folders and flags translate theirs into these.
 */
export type Change = { ids: string[]; add: string[]; remove: string[] };

/**
 * Everything the app asks of a mail service. Gmail, Outlook and IMAP each have one of these, and
 * the rest of the app never needs to know which one it is talking to.
 */
export interface MailService extends MailProvider {
  /** Seconds between two looks for new mail. */
  every: number;
  /** Fetches what changed there since last time. */
  pull(db: Db, box: Mailbox): Promise<void>;
  /** Brings in a bit more older mail, newest first. Asked again until the mailbox is ready. */
  importNext(db: Db, box: Mailbox): Promise<void>;
  /** False while the service would not allow more right now, so daily use is never held up. */
  canImport(): boolean;
  /** Set when mail thrown away here stays where it is there. */
  leaveTrash?: boolean;
  /** Carries out what was changed here: read, starred, filed, thrown away. */
  change(db: Db, box: Mailbox, changes: Change[]): Promise<void>;
  /** The bytes of an attached file. Null when it is no longer there. */
  file(messageId: string, partId: string): Promise<Buffer | null>;
}

/** The service no longer lets this app in. Only the person can fix that. */
export class AccessEnded extends Error {}
