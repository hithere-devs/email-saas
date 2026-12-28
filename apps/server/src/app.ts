import { existsSync } from "node:fs";
import { serveStatic } from "@hono/node-server/serve-static";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { chatModel, embedder } from "./ai/model";
import { streamEvents } from "./ai/stream";
import { answerFromMail, draftReply } from "./ai/write";
import { appRouter } from "./api/router";
import { createContext } from "./api/trpc";
import { currentUser, getAuth } from "./auth";
import { getDb } from "./db";
import { env, webDir } from "./env";
import { findMailbox } from "./mail/access";
import { searchMail, searchTerms } from "./mail/search";
import { getThread } from "./mail/threads";
import { recordClick, recordOpen } from "./mail/tracking";

const app = new Hono();

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      // Framed mail inherits this policy. Its own stricter policy hides remote images by default.
      imgSrc: ["'self'", "data:", "https:"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: "DENY",
    referrerPolicy: "same-origin",
  }),
);
app.use("/api/*", csrf({ origin: (origin) => origin === new URL(env().APP_URL).origin }));
app.use("/api/*", bodyLimit({ maxSize: 1024 * 1024 }));

app.get("/api/health", async (c) => {
  try {
    await getDb().execute(sql`select 1`);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});

app.on(["GET", "POST"], "/api/auth/*", (c) => getAuth().handler(c.req.raw));

app.all("/api/trpc/*", (c) =>
  fetchRequestHandler({
    endpoint: "/api/trpc",
    req: c.req.raw,
    router: appRouter,
    createContext: () => createContext(c.req.raw),
    onError({ error, path }) {
      if (error.code === "INTERNAL_SERVER_ERROR") console.error(`API error in ${path}:`, error);
    },
  }),
);

const askInput = z.object({ question: z.string().trim().min(1).max(500) });
app.post("/api/ask", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  const input = askInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.text("Ask a question first.", 400);
  const model = chatModel();
  if (!model) return c.text("No AI model is connected.", 412);

  const { question } = input.data;
  const hits = await searchMail(getDb(), user.id, searchTerms(question), {
    embed: embedder(),
    limit: 8,
    anyWord: true,
    meaning: question,
  });
  const sources = hits.map(({ text: _, ...hit }) => hit);
  return streamEvents(
    [{ type: "sources", sources }],
    answerFromMail(model, question, hits).stream as AsyncIterable<{ type: string }>,
  );
});

const draftInput = z.object({ threadId: z.string(), instruction: z.string().trim().max(1000) });
app.post("/api/draft", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  const input = draftInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.text("Choose a conversation first.", 400);
  const model = chatModel();
  if (!model) return c.text("No AI model is connected.", 412);

  const thread = await getThread(getDb(), user.id, input.data.threadId);
  const box = thread && (await findMailbox(getDb(), user.id, thread.mailboxId));
  if (!thread || !box) return c.text("That conversation no longer exists.", 404);
  return streamEvents(
    [],
    draftReply(model, thread, box, input.data.instruction).stream as AsyncIterable<{
      type: string;
    }>,
  );
});

app.all("/api/*", (c) => c.text("Not found.", 404));

/* Tracked mail. Readers always get what they came for, counted or not. */

const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

async function visitor(c: Context) {
  const user = await currentUser(c.req.raw).catch(() => null);
  return { userAgent: c.req.header("user-agent") ?? null, userId: user?.id };
}

app.get("/t/:token/open.gif", async (c) => {
  // Link checkers often send HEAD first, which Hono routes here too.
  if (c.req.method === "GET") {
    await recordOpen(getDb(), c.req.param("token"), await visitor(c)).catch((error) =>
      console.error("An open was not counted:", error),
    );
  }
  return c.body(pixel, 200, {
    "Content-Type": "image/gif",
    "Cache-Control": "no-store, max-age=0",
    // Mail apps show this image from their own address.
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
});

app.get("/t/:token/:link{[0-9]{1,4}}", async (c) => {
  if (c.req.method !== "GET") return c.body(null, 200);
  const url = await recordClick(
    getDb(),
    c.req.param("token"),
    Number(c.req.param("link")),
    await visitor(c),
  );
  c.header("Cache-Control", "no-store, max-age=0");
  c.header("Referrer-Policy", "no-referrer");
  return url ? c.redirect(url, 302) : c.text("This link no longer works.", 404);
});
app.all("/t/*", (c) => c.text("This link no longer works.", 404));

/* The built frontend. In development Vite serves it instead. */

if (existsSync(webDir)) {
  app.use(
    "/assets/*",
    serveStatic({
      root: webDir,
      onFound: (_path, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
    }),
  );
  app.get("*", serveStatic({ root: webDir }));
  app.get("*", serveStatic({ root: webDir, path: "index.html" }));
}

export { app };
