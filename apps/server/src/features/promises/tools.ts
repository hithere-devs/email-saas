import { and, eq, inArray, like, or } from "drizzle-orm";
import { z } from "zod";
import { agentTool, short, type Toolbox, ToolProblem } from "../../agent/tool";
import { localTime } from "../../ai/clock";
import { quote } from "../../ai/prompt";
import { promise, thread } from "../../db/schema";
import { listPromises, theirs } from "./list";

export const promisesTools: Toolbox = {
  list_promises: agentTool({
    description:
      "What the person promised to do for others, and what others promised them, with dates and conversations.",
    input: z.object({ whose: z.enum(["mine", "theirs", "both"]).optional() }),
    label: () => "Looking through promises",
    repeatable: true,
    run: async (c, { whose = "both" }) => {
      const all = await listPromises(c.db, c.userId, c.task.mailboxId ?? undefined, c.now);
      return (
        all
          .filter((p) => p.state === "open" && (whose === "both" || p.mine === (whose === "mine")))
          .map(
            (p) =>
              `<email promise="${short(p.id)}" conversation="${short(p.threadId)}" ${p.mine ? "promised-to" : "promised-by"}="${quote(p.name || p.address)}"${p.dueAt ? ` due="${localTime(p.dueAt, c.me.timeZone)}"` : ""}>${quote(p.what)}</email>`,
          )
          .join("\n") || "None are open."
      );
    },
  }),
  close_promise: agentTool({
    description: "Take promises off the list, by ID, when they were kept or no longer matter.",
    input: z.object({ ids: z.array(z.string().min(8)).min(1).max(50) }),
    label: ({ ids }) => `Closing ${ids.length} promise${ids.length === 1 ? "" : "s"}`,
    asks: "change",
    preview: async (_, input) => input,
    repeatable: true,
    run: async (c, { ids }) => {
      const own = c.db.select({ id: thread.id }).from(thread).where(theirs(c.db, c.userId));
      const gone = await c.db
        .update(promise)
        .set({ state: "kept", closedBy: "person" })
        .where(
          and(
            eq(promise.state, "open"),
            inArray(promise.threadId, own),
            or(...ids.map((id) => like(promise.id, `${id.replace(/[^\w-]/g, "").slice(0, 36)}%`))),
          ),
        )
        .returning({ id: promise.id });
      if (!gone.length) throw new ToolProblem("There are no open promises with those IDs.");
      return `Closed ${gone.length}.`;
    },
  }),
};
