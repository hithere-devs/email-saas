import { existsSync } from "node:fs";
import { serveStatic } from "@hono/node-server/serve-static";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { writerFor } from "./ai/autopilot";
import { chatModel } from "./ai/model";
import { streamEvents } from "./ai/stream";
import { draftReply } from "./ai/write";
import { appRouter } from "./api/router";
import { createContext } from "./api/trpc";
import { currentUser, getAuth } from "./auth";
import { getDb } from "./db";
import { env, webDir } from "./env";
import { appDoor, isTokenRequest } from "./features/apps/door";
import { freeNote, rememberOffer, usedTimes } from "./features/calendar/free";
import { withFileText } from "./features/documents/documents";
import { optOutPages } from "./features/health/opt-out";
import { withNotes } from "./features/people/ai";
import { getFeature } from "./features/settings";
import { teamDoor } from "./features/team/door";
import { readHeldFile } from "./features/team/leave";
import { listen, SpeechProblem } from "./features/voice/listen";
import { findAttachment, findMailbox } from "./mail/access";
import { MAX_FILES_BYTES, readFile, readFileByStart, saveFile } from "./mail/files";
import { serviceFor } from "./mail/providers";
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
    // An answer that sets one of these itself, such as an attachment, keeps its own.
    overwrite: false,
  }),
);
const sameOrigin = csrf({ origin: (origin) => origin === new URL(env().APP_URL).origin });
app.use("/api/*", (c, next) =>
  // Other apps ask for their tokens here, from their own servers and without anyone's cookie.
  isTokenRequest(c.req.path) ? next() : sameOrigin(c, next),
);
const smallBody = bodyLimit({ maxSize: 1024 * 1024 });
const fileBody = bodyLimit({
  maxSize: MAX_FILES_BYTES + 100_000,
  onError: (c) => c.text("Files can be 20 MB together. Send a link instead.", 413),
});
app.use("/api/*", (c, next) =>
  (["/api/files", "/api/speech"].includes(c.req.path) ? fileBody : smallBody)(c, next),
);

app.get("/api/health", async (c) => {
  try {
    await getDb().execute(sql`select 1`);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});

appDoor(app, getDb);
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
  const box = thread && (await findMailbox(db, user.id, thread.mailboxId, "answer"));
  if (!thread || !box) return c.text("That conversation no longer exists.", 404);
  const free = await freeNote(db, user.id);
  const writer = await withNotes(
    db,
    user.id,
    thread.people,
    await writerFor(db, { ...box, userId: user.id }),
  );
  const me = { ...writer, freeTimes: free?.text };
  const messages = await withFileText(db, user.id, thread.id, thread.messages);
  return streamEvents<{ type: "text"; text: string }>(async (emit) => {
    let written = "";
    for await (const part of draftReply(model, { ...thread, messages }, me, instruction, current)
      .stream) {
      if (part.type === "text-delta" && part.text) {
        written += part.text;
        emit({ type: "text", text: part.text });
      } else if (part.type === "error") throw part.error;
    }
    if (free) await rememberOffer(db, user.id, { threadId, times: usedTimes(free, [written]) });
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
  const id = c.req.param("id");
  const found =
    (await readFileByStart(getDb(), user.id, id)) ?? (await readHeldFile(getDb(), user.id, id));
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
  if (file.fileId && file.fileOwner) {
    const own = await readFile(getDb(), file.fileOwner, file.fileId);
    if (own) return c.body(new Uint8Array(own.data), 200, download(own.name));
  }
  if (!partId || !externalId) return c.text("Sample mail has no real files.", 404);
  try {
    const data = await (await serviceFor(box))?.file(externalId, partId);
    if (!data) return c.text("That file no longer exists.", 404);
    const inline = Boolean(file.contentId) && viewable.has(file.mimeType);
    return c.body(new Uint8Array(data), 200, {
      "Content-Type": inline ? file.mimeType : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=86400",
    });
  } catch (error) {
    console.error("A file could not be fetched from the mail service:", error);
    const name = box.provider === "gmail" ? "Gmail" : "Your mail service";
    return c.text(`${name} did not send the file. Try again in a moment.`, 502);
  }
});

/** Something that was said, as a short recording. It is turned into text and not kept. */
app.post("/api/speech", async (c) => {
  const user = await currentUser(c.req.raw);
  if (!user) return c.text("Sign in to continue.", 401);
  if (!(await getFeature(getDb(), user.id, "voice")).on) return c.text("Voice is off.", 403);
  const { sound, language } = await c.req.parseBody().catch(() => ({ sound: null, language: "" }));
  if (!(sound instanceof File) || !sound.size) return c.text("Nothing was recorded.", 400);
  try {
    return c.json({ text: await listen(sound, typeof language === "string" ? language : "") });
  } catch (error) {
    if (error instanceof SpeechProblem) return c.text(error.message, 502);
    throw error;
  }
});

app.route("/api/team", teamDoor);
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
optOutPages(app, getDb);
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
  app.get(
    "*",
    serveStatic({
      root: webDir,
      // A phone fetches the icon for its home screen from outside this page.
      onFound: (path, c) => {
        if (/\.(png|ico|svg|webmanifest)$/.test(path))
          c.header("Cross-Origin-Resource-Policy", "cross-origin");
      },
    }),
  );
  // Without this, a file that isn't here would be answered with the app, and a phone that looks for
  // an icon would get a page and show none. Longer addresses can end like a file: /mail/people/a@b.com
  app.on("GET", ["/assets/*", "/icons/*", "/:file{[^/]+\\.[a-z0-9]+}"], (c) =>
    c.text("There is no such file.", 404),
  );
  app.get("*", serveStatic({ root: webDir, path: "index.html" }));
}

export { app };
