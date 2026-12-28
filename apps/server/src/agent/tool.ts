import type { LanguageModel } from "ai";
import type { z } from "zod";
import type { Embedder } from "../ai/model";
import type { Writer } from "../ai/prompt";
import type { Db } from "../db";
import type { AgentAsks, agentTask } from "../db/schema";
import type { OpenBox } from "../mail/access";
import type { Preferences } from "../mail/preferences";
import type { Web } from "./web";

export type Task = typeof agentTask.$inferSelect;

/** Everything a tool may use. Made fresh for each step, so settings changed halfway count. */
export type Context = {
  db: Db;
  userId: string;
  task: Task;
  /** The person's mailboxes, the one new mail leaves from first. */
  boxes: OpenBox[];
  me: Writer;
  prefs: Preferences;
  model: LanguageModel;
  embed: Embedder | null;
  web: Web;
  /** How many helpers may work side by side. */
  atOnce: number;
  now: Date;
  signal: AbortSignal;
};
type Call = { id: string; progress: (done: number, total: number) => Promise<void> };

/** Said to the model when a tool cannot do what was asked, so it can try something else. */
export class ToolProblem extends Error {}

export type AgentTool<I = unknown> = {
  description: string;
  input: z.ZodType<I>;
  /** What it is doing, in plain words, for the person who watches. */
  label: (input: I) => string;
  /**
   * When a person has to say yes first.
   * "always": new abilities. "sending": what cannot be taken back. "change": what can be undone.
   */
  asks?: "always" | "sending" | "change";
  /** What the person sees before they decide. */
  preview?: (context: Context, input: I) => Promise<unknown>;
  /** For "sending": this use reaches nobody else, so it only counts as a change. */
  quiet?: (context: Context, input: I) => Promise<boolean>;
  /** Asks after all, although the person chose never to be asked. */
  unsure?: (context: Context, input: I) => Promise<boolean>;
  /** Running it again after a restart does no harm. */
  repeatable?: boolean;
  /** The answer comes from the person, and not from running anything. */
  answered?: boolean;
  run: (context: Context, input: I, call: Call) => Promise<string>;
};

/** Keeps the input type inside one tool, while a set of tools can hold any of them. */
export const agentTool = <I>(tool: AgentTool<I>) => tool as AgentTool;
export type Toolbox = Record<string, AgentTool>;

export async function needsYes(
  tool: AgentTool,
  asks: AgentAsks,
  context: Context,
  input: unknown,
): Promise<boolean> {
  if (tool.answered || tool.asks === "always") return true;
  if (asks === "always") return Boolean(tool.asks);
  if (tool.asks !== "sending" || (await tool.quiet?.(context, input))) return false;
  return asks === "sending" || Boolean(await tool.unsure?.(context, input));
}

/** IDs are long, and models copy short ones more reliably. */
export const short = (id: string) => id.slice(0, 8);
