import { existsSync } from "node:fs";
import { serveStatic } from "@hono/node-server/serve-static";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { type AssistantEvent, runAssistant } from "./ai/assistant";
import { writerFor } from "./ai/autopilot";
import { chatModel, embedder } from "./ai/model";
import { streamEvents } from "./ai/stream";
import { draftReply } from "./ai/write";
import { appRouter } from "./api/router";
import { createContext } from "./api/trpc";
import { currentUser, getAuth } from "./auth";
import { getDb } from "./db";
import { mailbox } from "./db/schema";
import { env, webDir } from "./env";
import { gmailFor } from "./gmail/connect";
import { findPart } from "./gmail/parse";
import { findAttachment, findMailbox } from "./mail/access";
import { listContacts } from "./mail/contacts";
import { MAX_FILES_BYTES, readFile, saveFile } from "./mail/files";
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
const smallBody = bodyLimit({ maxSize: 1024 * 1024 });
const fileBody = bodyLimit({
  maxSize: MAX_FILES_BYTES + 100_000,
  onError: (c) => c.text("Files can be 20 MB together. Send a link instead.", 413),
});
app.use("/api/*", (c, next) => (c.req.path === "/api/files" ? fileBody : smallBody)(c, next));

app.get("/api/health", async (c) => {
  try {
    await getDb().execute(sql`select 1`);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});

app.on(["GET", "POST"], "/api/auth/*", (c) => getAuth().handler(c.req.raw));

// For Google clients that were registered with another address, such as one from an older app.
app.get("/api/*", async (c, next) => {
  const custom = env().GOOGLE_REDIRECT_URI;
  if (!custom || new URL(custom).pathname !== c.req.path) return next();
  const url = new URL(c.req.url);
  url.pathname = "/api/auth/callback/google";
  return getAuth().handler(new Request(url, c.req.raw));
});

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

const assistantInput = z.object({
  mailboxId: z.string().optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string().trim().min(1).max(8000),
      }),
    )
    .min(1)
    .max(30)
    .refine((turns) => turns.at(-1)?.role === "user"),
});
app.post("/api/assistant", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  const input = assistantInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.text("Ask a question first.", 400);
  const model = chatModel();
  if (!model) return c.text("No AI model is connected.", 412);
  const { mailboxId } = input.data;
  const box = await findMailbox(getDb(), user.id, mailboxId);
  if (!box) return c.text("Add a mailbox first.", 404);

  const db = getDb();
  const [me, contacts, boxes] = await Promise.all([
    writerFor(db, box),
    listContacts(db, user.id, mailboxId),
    db.select().from(mailbox).where(eq(mailbox.userId, user.id)),
  ]);
  return streamEvents<AssistantEvent>((emit) =>
    runAssistant({
      db,
      model,
      embed: embedder(),
      userId: user.id,
      mailboxId,
      me: { ...me, mailboxId: box.id },
      addresses: new Map(boxes.map((b) => [b.id, b.address])),
      contacts,
      turns: input.data.messages,
      emit,
      signal: c.req.raw.signal,
    }),
  );
});

const draftInput = z.object({
  threadId: z.string(),
  instruction: z.string().trim().max(1000),
  current: z.string().max(20_000).optional(),
});
app.post("/api/draft", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  const input = draftInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.text("Choose a conversation first.", 400);
  const model = chatModel();
  if (!model) return c.text("No AI model is connected.", 412);

  const db = getDb();
  const { threadId, instruction, current } = input.data;
  const thread = await getThread(db, user.id, threadId);
  const box = thread && (await findMailbox(db, user.id, thread.mailboxId));
  if (!thread || !box) return c.text("That conversation no longer exists.", 404);
  const me = await writerFor(db, box);
  return streamEvents<{ type: "text"; text: string }>(async (emit) => {
    for await (const part of draftReply(model, thread, me, instruction, current).stream) {
      if (part.type === "text-delta" && part.text) emit({ type: "text", text: part.text });
      else if (part.type === "error") throw part.error;
    }
  });
});

app.post("/api/files", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  const upload = (await c.req.parseBody().catch(() => null))?.file;
  if (!(upload instanceof File)) return c.text("Choose a file first.", 400);
  if (!upload.size) return c.text("That file is empty.", 400);
  if (upload.size > MAX_FILES_BYTES)
    return c.text("Files can be 20 MB together. Send a link instead.", 413);
  const data = Buffer.from(await upload.arrayBuffer());
  return c.json(
    await saveFile(getDb(), user.id, { name: upload.name, mimeType: upload.type, data }),
  );
});

/** Files from people and from strangers are only ever downloaded, never opened as a page here. */
const download = (name: string) => ({
  "Content-Type": "application/octet-stream",
  "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cache-Control": "private, no-store",
});
app.get("/api/files/:id", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  const found = await readFile(getDb(), user.id, c.req.param("id"));
  if (!found) return c.text("That file no longer exists.", 404);
  return c.body(new Uint8Array(found.data), 200, download(found.name));
});

/** Pictures that are safe to show in the page. Anything else is only ever downloaded. */
const viewable = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

app.get("/api/attachments/:id", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  const file = await findAttachment(getDb(), user.id, c.req.param("id"));
  if (!file) return c.text("That file no longer exists.", 404);
  const { partId, externalId, box } = file;
  if (file.fileId) {
    const own = await readFile(getDb(), user.id, file.fileId);
    if (own) return c.body(new Uint8Array(own.data), 200, download(own.name));
  }
  if (!partId || !externalId) return c.text("Sample mail has no real files.", 404);
  try {
    const client = gmailFor(box);
    const part = findPart((await client.message(externalId)).payload, partId);
    const data =
      part?.body?.data ??
      (part?.body?.attachmentId &&
        (await client.attachment(externalId, part.body.attachmentId)).data);
    if (!data) return c.text("That file no longer exists.", 404);
    const inline = Boolean(file.contentId) && viewable.has(file.mimeType);
    return c.body(Buffer.from(data, "base64url"), 200, {
      "Content-Type": inline ? file.mimeType : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=86400",
    });
  } catch (error) {
    console.error("A file could not be fetched from Gmail:", error);
    return c.text("Gmail did not send the file. Try again in a moment.", 502);
  }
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
