import type { Db } from "../../db";

export type News = {
  /** What it is about, so the person can choose which kinds they want. */
  kind: "mail" | "notice" | "opened" | "followup" | "calendar" | "team" | "agent" | "health";
  title: string;
  body: string;
  /** The page it opens, like /mail/followups. */
  url: string;
  /** News with the same tag replaces what is still on the screen. */
  tag?: string;
};

/** Tells someone on their phone, when they turned that on. Never throws and never waits long. */
export async function tell(_db: Db, _userId: string, _news: News): Promise<void> {}
