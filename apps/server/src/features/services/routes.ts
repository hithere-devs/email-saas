import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { bad, missing, router, userProcedure } from "../../api/trpc";
import type { Db } from "../../db";
import { mailbox, mailConnection, mailFolder } from "../../db/schema";
import { googleEnabled, microsoftEnabled } from "../../env";
import { AccessEnded } from "../../mail/service";
import { getFeature } from "../settings";
import { connectImap, connectOutlook } from "./connect";
import { findService } from "./find";
import { ServiceProblem } from "./hosts";
import { isMain, listFolders, stopWatching } from "./places";
import { findConnection } from "./service";

const server = z.object({
  host: z.string().trim().min(3).max(253),
  port: z.number().int().min(1).max(65_535),
  tls: z.enum(["tls", "starttls"]),
});

/** What the person can put right is shown to them. The rest goes to the log. */
function explain(error: unknown): never {
  if (error instanceof ServiceProblem || error instanceof AccessEnded) throw bad(error.message);
  console.error("Connecting a mailbox failed:", error);
  throw new TRPCError({
    code: "BAD_GATEWAY",
    message: "The mail service answered with something unexpected. Try again in a moment.",
  });
}

/** Sample visitors are deleted after a day, and real mail does not belong there. */
function noGuests(user: object) {
  if ("isAnonymous" in user && user.isAnonymous)
    throw bad(
      "Make an account first. This one is only for looking around and is deleted after a day.",
    );
}

/** Only for the owner, because it is about how the mailbox is reached. */
async function mine(db: Db, userId: string, id: string) {
  const [box] = await db
    .select()
    .from(mailbox)
    .where(and(eq(mailbox.id, id), eq(mailbox.userId, userId)));
  const connection = box && (await findConnection(db, box.id));
  if (!box || !connection) throw missing("mailbox");
  return { box, connection };
}

export const servicesRoutes = router({
  /** Which kinds of mailbox can be added here, and what is in the way of the others. */
  choices: userProcedure.query(async ({ ctx }) => {
    const { on, settings } = await getFeature(ctx.db, ctx.user.id, "services");
    return {
      on,
      gmail: googleEnabled(),
      /** The server was set up for it. */
      microsoft: microsoftEnabled(),
      outlook: on && settings.outlook && microsoftEnabled(),
      imap: on && settings.imap,
    };
  }),

  /** Finds the settings that go with an address. Null when they have to be filled in. */
  lookUp: userProcedure
    .input(z.object({ address: z.email().max(254) }))
    .mutation(({ input }) => findService(input.address.trim().toLowerCase())),

  /** Called after Microsoft sends the person back. */
  connectOutlook: userProcedure.mutation(({ ctx }) => {
    noGuests(ctx.user);
    return connectOutlook(ctx.db, ctx.user.id).catch(explain);
  }),

  connectImap: userProcedure
    .input(
      z.object({
        address: z.email().max(254),
        password: z.string().min(1).max(500),
        name: z.string().max(100).optional(),
        service: z.string().trim().max(60).default(""),
        login: z.string().trim().min(1).max(254),
        servers: z.object({ imap: server, smtp: server }),
        savesSent: z.boolean().default(false),
        /** Someone without a mailbox has no way to the settings yet. */
        turnOn: z.boolean().default(false),
      }),
    )
    .mutation(({ ctx, input: { turnOn, ...form } }) => {
      noGuests(ctx.user);
      return connectImap(ctx.db, ctx.user.id, form, { turnOn }).catch(explain);
    }),

  /** Everything about how one of these mailboxes is connected. Never the password. */
  mailbox: userProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const { box, connection } = await mine(ctx.db, ctx.user.id, input.id);
    const folders = await listFolders(ctx.db, box.id);
    return {
      name: connection.name,
      login: connection.login,
      servers: connection.servers,
      savesSent: connection.savesSent,
      problem: connection.problem,
      mode: connection.folders,
      doneTo: connection.doneTo,
      leaveTrash: connection.leaveTrash,
      sentCopy: connection.sentCopy,
      folders: folders
        .filter((f) => f.role !== "gone")
        .map((f) => ({
          id: f.externalId,
          name: f.name,
          role: f.role,
          watched: f.watched,
          /** These always come in, or never do. */
          fixed: isMain(f.role) || f.role === "junk" || f.role === "drafts",
        })),
    };
  }),

  updateMailbox: userProcedure
    .input(
      z.object({
        id: z.string(),
        mode: z.enum(["all", "main", "chosen"]).optional(),
        /** The folders that come in, for the mode "chosen". */
        chosen: z.array(z.string()).max(1000).optional(),
        doneTo: z.string().nullable().optional(),
        leaveTrash: z.boolean().optional(),
        sentCopy: z.enum(["auto", "always", "never"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { box } = await mine(ctx.db, ctx.user.id, input.id);
      const { mode, chosen, doneTo, leaveTrash, sentCopy } = input;
      if (doneTo) {
        const folder = (await listFolders(ctx.db, box.id)).find((f) => f.externalId === doneTo);
        if (!folder || !["archive", "all", "other"].includes(folder.role)) throw missing("folder");
      }
      if (chosen?.length)
        await ctx.db
          .update(mailFolder)
          // A folder that comes in again is looked through from the start.
          .set({ watched: true, state: {} })
          .where(
            and(
              eq(mailFolder.mailboxId, box.id),
              eq(mailFolder.role, "other"),
              eq(mailFolder.watched, false),
              inArray(mailFolder.externalId, chosen),
            ),
          );
      const patch = {
        ...(mode && { folders: mode }),
        ...(chosen && { folders: "chosen" as const }),
        ...(doneTo !== undefined && { doneTo }),
        ...(leaveTrash !== undefined && { leaveTrash }),
        ...(sentCopy && { sentCopy }),
      };
      if (Object.keys(patch).length)
        await ctx.db
          .update(mailConnection)
          // The list of folders is gone through again, so the choice takes effect at once.
          .set({ ...patch, ...((mode || chosen) && { foldersAt: null }) })
          .where(eq(mailConnection.mailboxId, box.id));
      if (chosen) await dropOthers(ctx.db, box.id, chosen);
      if (mode || chosen) await soon(ctx.db, box.id);
      return { id: box.id };
    }),

  /** Looks for new mail now. */
  syncNow: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const { box } = await mine(ctx.db, ctx.user.id, input.id);
    await soon(ctx.db, box.id);
    return { id: box.id };
  }),

  /** Goes through every folder again, as far back as the settings say now. Nothing is lost. */
  lookAgain: userProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const { box } = await mine(ctx.db, ctx.user.id, input.id);
    await ctx.db.update(mailFolder).set({ state: {} }).where(eq(mailFolder.mailboxId, box.id));
    await ctx.db
      .update(mailbox)
      .set({ syncState: "importing", syncFailures: 0, nextSyncAt: null })
      .where(and(eq(mailbox.id, box.id), ne(mailbox.syncState, "reconnect")));
    return { id: box.id };
  }),
});

const soon = (db: Db, id: string) =>
  db
    .update(mailbox)
    .set({ nextSyncAt: null, syncFailures: 0 })
    .where(and(eq(mailbox.id, id), isNull(mailbox.syncClaimedAt)));

/** Marks folders that were not chosen. The next look then lets go of what lies in them. */
async function dropOthers(db: Db, mailboxId: string, chosen: string[]) {
  for (const folder of await listFolders(db, mailboxId))
    if (folder.role === "other" && folder.watched && !chosen.includes(folder.externalId))
      await stopWatching(db, folder.id);
}
