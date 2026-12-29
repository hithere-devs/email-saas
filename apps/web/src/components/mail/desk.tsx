import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import type { Mailbox, MailFile, Outgoing, Person, ThreadRow } from "@/lib/trpc";
import type { FollowUpChoice } from "../features/followups/picker";
import type { Draft } from "./composer";

/** What your side shows. "context" belongs to whatever is open on their side. */
export type View =
  | { kind: "context" }
  | { kind: "search" }
  | { kind: "task"; id: string }
  /** Room to write a longer request, with files or for later. */
  | { kind: "tell"; text?: string; drop?: File[] }
  /** `edit` is a letter that something else will send, so it can only be changed here. */
  | { kind: "write"; draft: Draft; edit?: boolean }
  | { kind: "aside" }
  | { kind: "shortcuts" };

export type How = "answered" | "nudged" | "done" | "snoozed" | "kept";

type Row = Pick<ThreadRow, "id" | "lastMessageAt">;
export type Resumed = { threadId: string; draft?: Draft; text?: string };
export type QuickAnswer = {
  thread: Row;
  to: Person[];
  text: string;
  track: boolean;
  files: MailFile[];
  /** A time chosen by the person. Without one it leaves after the undo time. */
  sendAt?: Date;
  nudge?: boolean;
  /** What happens when nobody answers. Left out, the settings decide. */
  followUp?: FollowUpChoice | null;
  /** What the AI had written, when the person started from that. */
  written?: string;
};

export type Desk = {
  boxes: Mailbox[];
  /** The one mailbox in view, or null while all of them are. */
  only: Mailbox | null;
  pickMailbox: (id: string | null) => void;
  /** What to ask the server for, so every screen follows the switcher. */
  scope: { mailboxId?: string };
  /** Mail from several mailboxes is on screen together, so each conversation says whose it is. */
  tagged: boolean;
  /** Who new mail comes from: the mailbox in view, then the default sender. */
  sender: Mailbox;
  boxOf: (mailboxId: string) => Mailbox;
  /** The name of the connected AI model, or null. */
  ai: string | null;
  /** The model the agent works with, or null. */
  agent: string | null;
  canTrack: boolean;
  view: View;
  open: (view: View) => void;
  close: () => void;
  slot: HTMLElement | null;
  /** Conversations dealt with in this visit, so they leave the screen before the server catches up. */
  handled: ReadonlyMap<string, How>;
  /** Replies that are planned or on their way, by conversation. These no longer need anyone. */
  leaving: ReadonlyMap<string, Outgoing>;
  handle: (row: Row, how: How) => void;
  unhandle: (threadId: string) => void;
  /** Sends a plain reply to everyone in the conversation, with time to take it back. */
  answer: (answer: QuickAnswer) => void;
  /** Says a message is on its way and offers to take it back. */
  announce: (message: { id: string; to: Person[]; sendAt: Date }) => void;
  /** A message that was taken back, ready to edit again. */
  resumed: Resumed | null;
  resume: (resumed: Resumed) => void;
  clearResumed: () => void;
  receiveSample: () => void;
  /** Nothing is left, so your side takes the whole window. */
  clear: boolean;
  setClear: (clear: boolean) => void;
};

const DeskContext = createContext<Desk | null>(null);
export const DeskProvider = DeskContext.Provider;

export function useDesk() {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error("useDesk needs the workspace around it.");
  return desk;
}

/** A new message in a conversation makes it a new thing to deal with. */
export const rowKey = (row: Row) => `${row.id} ${row.lastMessageAt.getTime()}`;

/** Puts what belongs to the open screen on your side. */
export function Side({ children }: { children: React.ReactNode }) {
  const { slot } = useDesk();
  return slot && createPortal(children, slot);
}
