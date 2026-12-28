import { eq } from "drizzle-orm";
import { z } from "zod";
import { agentTool, type Toolbox, ToolProblem } from "../../agent/tool";
import { localTime } from "../../ai/clock";
import { quote } from "../../ai/prompt";
import { mailbox, mailConnection } from "../../db/schema";

const names = {
  gmail: "Gmail",
  outlook: "Outlook",
  imap: "another service",
  sample: "sample mail",
};

/** What the agent can do with it, while it is on. */
export const servicesTools: Toolbox = {
  check_mailboxes: agentTool({
    description:
      "Shows every mailbox with its mail service, when it was last checked, and what is wrong when mail does not arrive. Can also look for new mail right now.",
    input: z.object({
      look_now: z.boolean().optional().describe("Also look for new mail, which takes some seconds"),
    }),
    label: ({ look_now }) => (look_now ? "Looking for new mail" : "Checking your mailboxes"),
    repeatable: true,
    run: async (c, { look_now }) => {
      const rows = await c.db
        .select({ box: mailbox, connection: mailConnection })
        .from(mailbox)
        .leftJoin(mailConnection, eq(mailConnection.mailboxId, mailbox.id))
        .where(eq(mailbox.userId, c.userId))
        .orderBy(mailbox.createdAt);
      if (!rows.length) throw new ToolProblem("There is no mailbox.");
      if (look_now)
        await c.db.update(mailbox).set({ nextSyncAt: null }).where(eq(mailbox.userId, c.userId));
      const lines = rows.map(({ box, connection }) => {
        const state =
          box.provider === "sample"
            ? "made-up mail, nothing is really sent"
            : box.syncState === "reconnect"
              ? "disconnected, the person has to connect it again in Settings"
              : box.syncState === "importing"
                ? `bringing in older mail, ${box.importedThreads} conversations so far`
                : box.syncFailures >= 3
                  ? `not answering. ${connection?.problem ?? ""}`.trim()
                  : box.syncedAt
                    ? `up to date, last checked ${localTime(box.syncedAt, c.me.timeZone)}`
                    : "connected, not checked yet";
        return `<mailbox name="${quote(box.label)}" address="${quote(box.address)}" service="${quote(connection?.name ?? names[box.provider])}">${state}</mailbox>`;
      });
      return `${lines.join("\n")}${look_now ? "\nNew mail will be here in a few seconds." : ""}`;
    },
  }),
};
