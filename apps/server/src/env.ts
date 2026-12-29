import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const blank = (value: unknown) => (value === "" ? undefined : value);
const optional = z.preprocess(blank, z.string().optional());
const optionalUrl = z.preprocess(blank, z.url().optional());

const schema = z.object({
  DATABASE_URL: optional,
  BETTER_AUTH_SECRET: optional,
  PORT: z.preprocess(blank, z.coerce.number().int().default(4000)),
  APP_URL: z.preprocess(blank, z.url().default("http://localhost:3000")),
  /** Where tracked mail reports back, when this server has no public address: see apps/relay. */
  TRACKING_URL: optionalUrl,
  TRACKING_SECRET: optional,
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  GOOGLE_REDIRECT_URI: optionalUrl,
  /** For Outlook mailboxes: an app registered with Microsoft. See docs/features/services.md. */
  MICROSOFT_CLIENT_ID: optional,
  MICROSOFT_CLIENT_SECRET: optional,
  /** Leave empty for every kind of account. A company can put its own directory here. */
  MICROSOFT_TENANT: optional,
  /** How far back to import when a mailbox is connected. */
  IMPORT_DAYS: z.preprocess(blank, z.coerce.number().int().min(1).max(3650).default(90)),
  AI_BASE_URL: optionalUrl,
  AI_MODEL: optional,
  AI_API_KEY: optional,
  /** The model for the agent. Without these it uses the everyday model above. */
  AGENT_BASE_URL: optionalUrl,
  AGENT_MODEL: optional,
  AGENT_API_KEY: optional,
  /** How much the agent's model can hold, in tokens. */
  AGENT_CONTEXT: z.preprocess(blank, z.coerce.number().int().min(8000).optional()),
  /** Web search: your own SearXNG, or a key for Brave or Tavily. */
  SEARCH_URL: optionalUrl,
  BRAVE_API_KEY: optional,
  TAVILY_API_KEY: optional,
  EMBEDDING_MODEL: optional,
  EMBEDDING_BASE_URL: optionalUrl,
  EMBEDDING_API_KEY: optional,
  /** Turns speech into text: a service with OpenAI's address for that, such as Whisper. */
  SPEECH_BASE_URL: optionalUrl,
  SPEECH_MODEL: optional,
  SPEECH_API_KEY: optional,
  SAMPLE_MAILBOX: optional,
  /** "off" makes a server private: the first person can join, and after that nobody. */
  SIGN_UPS: optional,
});

export const isProduction = process.env.NODE_ENV === "production";

/** The apps/server folder, both when run from source and from the built bundle. */
export const serverRoot = join(import.meta.dirname, "..");
export const dataDir = join(serverRoot, ".data");
export const webDir = join(serverRoot, "../web/dist");

const envFile = join(serverRoot, "../../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

let cached: z.infer<typeof schema> | undefined;
export function env() {
  cached ??= schema.parse(process.env);
  return cached;
}

export const googleEnabled = () => Boolean(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET);

export const microsoftEnabled = () =>
  Boolean(env().MICROSOFT_CLIENT_ID && env().MICROSOFT_CLIENT_SECRET);

export function sampleMailboxEnabled() {
  const setting = env().SAMPLE_MAILBOX;
  return setting ? setting === "1" || setting === "true" : !isProduction;
}

/** Development gets a generated secret so a fresh clone runs. Production must set one. */
export function authSecret() {
  const configured = env().BETTER_AUTH_SECRET;
  if (configured) return configured;
  if (isProduction) throw new Error("Set BETTER_AUTH_SECRET before running in production.");
  const file = join(dataDir, "auth-secret");
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
  }
  return readFileSync(file, "utf8");
}
