import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { embedMany, wrapLanguageModel } from "ai";
import { EMBEDDING_DIMENSIONS } from "../db/schema";
import { env } from "../env";
import { oneAtATime } from "./priority";

/**
 * The first whole JSON object in an answer. Asked for one, some models give a second one right after
 * it, or words around it, and the whole answer would be lost.
 */
export function firstObject(text: string) {
  const start = text.indexOf("{");
  if (start < 0) return text;
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return text;
}

type Model = Parameters<typeof wrapLanguageModel>[0]["model"];
export const tolerant = (model: Model) =>
  wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate, params }) => {
        const answer = await doGenerate();
        if (params.responseFormat?.type !== "json") return answer;
        // A second object can come as a part of its own, so they are looked at together.
        const said = answer.content.flatMap((part) => (part.type === "text" ? part.text : []));
        const others = answer.content.filter((part) => part.type !== "text");
        const text = firstObject(said.join(""));
        return { ...answer, content: [...others, { type: "text" as const, text }] };
      },
    },
  });

type Service = { baseURL: string; apiKey?: string; name: string };
/**
 * Any service that speaks OpenAI's language, or Amazon Bedrock with an address like
 * bedrock://ap-south-1. That one signs in with the role of the server, so there is no key to keep.
 */
function open({ baseURL, apiKey, name }: Service, model: string) {
  const { protocol, hostname } = new URL(baseURL);
  if (protocol === "bedrock:")
    return tolerant(
      createAmazonBedrock({ region: hostname, credentialProvider: fromNodeProviderChain() })(model),
    );
  const service = createOpenAICompatible({
    name,
    baseURL,
    apiKey,
    // Sends the expected answer format along, which sorting depends on.
    supportsStructuredOutputs: name === "ai",
    includeUsage: true,
  });
  return tolerant(service.chatModel(model));
}

/** The configured chat model, or null when this install has none. */
export function chatModel() {
  const { AI_BASE_URL, AI_MODEL, AI_API_KEY } = env();
  if (!AI_BASE_URL || !AI_MODEL) return null;
  return open({ name: "ai", baseURL: AI_BASE_URL, apiKey: AI_API_KEY }, AI_MODEL);
}

/** The model for the agent. It may be another one, because long tasks ask more of a model. */
export function agentModel() {
  const { AGENT_BASE_URL, AGENT_MODEL, AGENT_API_KEY, AI_BASE_URL, AI_API_KEY } = env();
  if (!AGENT_MODEL) return chatModel();
  const baseURL = AGENT_BASE_URL ?? AI_BASE_URL;
  if (!baseURL) return null;
  const apiKey = AGENT_API_KEY ?? (AGENT_BASE_URL ? undefined : AI_API_KEY);
  return open({ name: "agent", baseURL, apiKey }, AGENT_MODEL);
}
/** A model on your own machine does one thing at a time. A service can do several. */
const agentIsLocal = () => oneAtATime(env().AGENT_BASE_URL ?? env().AI_BASE_URL);
export const agentAtOnce = () => (agentIsLocal() ? 1 : 6);
/** How much its model can hold. Services hold far more than what fits on most computers. */
export const agentRoom = () => env().AGENT_CONTEXT ?? (agentIsLocal() ? 16_000 : 100_000);

export type Embedder = (texts: string[]) => Promise<number[][]>;

/** Turns text into vectors for search by meaning, or null when no embedding model is set. */
export function embedder(): Embedder | null {
  const e = env();
  const baseURL = e.EMBEDDING_BASE_URL ?? e.AI_BASE_URL;
  if (!baseURL || !e.EMBEDDING_MODEL) return null;
  const model = createOpenAICompatible({
    name: "embeddings",
    baseURL,
    apiKey: e.EMBEDDING_API_KEY ?? e.AI_API_KEY,
  }).embeddingModel(e.EMBEDDING_MODEL);
  return async (values) => {
    const { embeddings } = await embedMany({ model, values });
    const size = embeddings[0]?.length;
    if (size !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `EMBEDDING_MODEL returned ${size} dimensions, but search needs ${EMBEDDING_DIMENSIONS}.`,
      );
    }
    return embeddings;
  };
}

export const canListen = () => Boolean(env().SPEECH_BASE_URL && env().SPEECH_MODEL);
export const aiStatus = () => ({
  /** This server can turn speech into text itself. */
  speech: canListen(),
  chat: env().AI_BASE_URL ? (env().AI_MODEL ?? null) : null,
  embeddings: embedder() ? (env().EMBEDDING_MODEL ?? null) : null,
});
