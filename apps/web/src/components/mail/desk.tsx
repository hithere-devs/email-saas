import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import type { Person, ThreadRow } from "@/lib/trpc";
import type { Draft } from "./composer";

/** What your side shows. "context" belongs to whatever is open on their side. */
export type View =
  | { kind: "context" }
  | { kind: "search" }
  | { kind: "assistant" }
  | { kind: "write"; draft: Draft }
  | { kind: "settings" }
  | { kind: "shortcuts" };

export type How = "answered" | "nudged" | "done" | "snoozed" | "kept";

type Row = Pick<ThreadRow, "id" | "lastMessageAt">;
export type Resumed = { threadId: string; draft?: Draft; text?: string };
export type QuickAnswer = {
  thread: Row;
  to: Person[];
  text: string;
  track: boolean;
  nudge?: boolean;
};

export type Desk = {
  box: { id: string; address: string; name: string; provider: string; archiveOnDone: boolean };
  /** The name of the connected AI model, or null. */
  ai: string | null;
  canTrack: boolean;
  view: View;
  open: (view: View) => void;
  close: () => void;
  slot: HTMLElement | null;
  /** Conversations dealt with in this visit, so they leave the screen before the server catches up. */
  handled: ReadonlyMap<string, How>;
  handle: (row: Row, how: How) => void;
  unhandle: (threadId: string) => void;
  /** Sends a plain reply to everyone in the conversation, with ten seconds to take it back. */
  answer: (answer: QuickAnswer) => void;
  /** Says a message is on its way and offers to take it back. */
  announce: (message: { id: string; to: Person[] }) => void;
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
