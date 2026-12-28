import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { createGuardedFetch } from "guarded-fetch";
import type { z } from "zod";
import type { Db } from "../db";
import { agentConnection } from "../db/schema";
import { authSecret, isProduction } from "../env";
import { type AgentTool, type Toolbox, ToolProblem } from "./tool";

type Connection = typeof agentConnection.$inferSelect;
const MAX_RESULT = 12_000;

/** Services on this machine are allowed while developing, and never on a server others can use. */
async function open(url: string, secret: string | null): Promise<MCPClient> {
  const fetch = createGuardedFetch({
    trustedOrigins: isProduction ? [] : [new URL(url).origin],
  });
  const client = await createMCPClient({
    transport: {
      type: "http",
      url,
      fetch: fetch as typeof globalThis.fetch,
      redirect: "error",
      ...(secret && { headers: { Authorization: `Bearer ${secret}` } }),
    },
  });
  const close = client.close.bind(client);
  client.close = async () => {
    await close();
    await fetch.close();
  };
  return client;
}
const reveal = (secret: string | null) =>
  secret ? symmetricDecrypt({ key: authSecret(), data: secret }) : null;

export const connectionName = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);

/** Tries the service first, so what is saved also works. Returns the tools it offers. */
export async function saveConnection(
  db: Db,
  userId: string,
  { name, url, secret }: { name: string; url: string; secret?: string },
) {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol))
    throw new ToolProblem("That is not a web address.");
  const tools = await list(url, secret ?? null).catch(() => {
    throw new ToolProblem(
      "The service did not answer as an MCP server. Check the address, and whether it needs a key.",
    );
  });
  const values = {
    url,
    secret: secret ? await symmetricEncrypt({ key: authSecret(), data: secret }) : null,
    enabled: true,
  };
  await db
    .insert(agentConnection)
    .values({ userId, name: connectionName(name) || "service", ...values })
    .onConflictDoUpdate({ target: [agentConnection.userId, agentConnection.name], set: values });
  return tools;
}

/** What one saved service offers. Null when it is not theirs. */
export async function listConnectionTools(db: Db, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(agentConnection)
    .where(and(eq(agentConnection.id, id), eq(agentConnection.userId, userId)));
  if (!row) return null;
  return list(row.url, await reveal(row.secret)).catch(() => {
    throw new ToolProblem("The service does not answer right now.");
  });
}

async function list(url: string, secret: string | null) {
  const client = await open(url, secret);
  try {
    const { tools } = await client.listTools();
    return tools.map((t) => ({ name: t.name, description: t.description ?? "" }));
  } finally {
    await client.close().catch(() => {});
  }
}

const asText = (result: unknown) => {
  const { content, structuredContent } = result as {
    content?: { type: string; text?: string }[];
    structuredContent?: unknown;
  };
  const text = content?.map((part) => part.text ?? `[${part.type}]`).join("\n");
  return text || JSON.stringify(structuredContent ?? result);
};

/** The tools of every connected service. One that does not answer is left out, with a reason. */
export async function connectedTools(db: Db, userId: string) {
  const rows = await db
    .select()
    .from(agentConnection)
    .where(and(eq(agentConnection.userId, userId), eq(agentConnection.enabled, true)));
  const tools: Toolbox = {};
  const failed: string[] = [];
  const clients: MCPClient[] = [];
  await Promise.all(
    rows.map(async (row) => {
      try {
        const client = await open(row.url, await reveal(row.secret));
        clients.push(client);
        const offered = await client.listTools();
        const run = client.toolsFromDefinitions(offered);
        for (const { name, description = "" } of offered.tools) {
          const made = run[name];
          if (made) tools[`${row.name}__${name}`.slice(0, 64)] = wrap(row, name, description, made);
        }
      } catch {
        failed.push(row.name);
      }
    }),
  );
  return {
    tools,
    failed,
    close: async () => void (await Promise.allSettled(clients.map((c) => c.close()))),
  };
}

function wrap(
  row: Connection,
  name: string,
  description: string,
  made: Awaited<ReturnType<MCPClient["tools"]>>[string],
): AgentTool {
  return {
    description: `${description} (from ${row.name})`.trim(),
    input: made.inputSchema as unknown as z.ZodType<unknown>,
    label: () => `Using ${name.replaceAll("_", " ")} in ${row.name}`,
    // What an outside tool does is unknown here, so it asks until the person trusts it.
    asks: row.trusted.includes(name) ? undefined : "sending",
    preview: async (_, input) => ({ service: row.name, tool: name, input }),
    run: async (c, input, call) => {
      const result = await made.execute?.(
        input as never,
        {
          toolCallId: call.id,
          messages: [],
          abortSignal: c.signal,
        } as never,
      );
      const text = asText(result);
      return `<page>${text.slice(0, MAX_RESULT).replaceAll(/<(\/?)page/gi, "&lt;$1page")}</page>`;
    },
  };
}
