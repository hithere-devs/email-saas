import { z } from "zod";
import { agentTool, type Toolbox, ToolProblem } from "../../agent/tool";
import { localTime } from "../../ai/clock";
import { addressOrDomain } from "../followups/settings";
import { addNever, allowAgain, asEntry, listNever } from "./never";
import { overview } from "./overview";

const states = {
  good: "everything is in order",
  fix: "something needs fixing",
  paused: "automatic mail is paused",
  unknown: "not looked at yet",
};

/** What the agent can do with it, while it is on. */
export const healthTools: Toolbox = {
  check_sender_health: agentTool({
    description:
      "See whether mail from the person's mailboxes arrives: the settings of their domain and what to fix, how many emails may still go out today and the next days, and the last 30 days.",
    input: z.object({}),
    label: () => "Checking how well mail arrives",
    repeatable: true,
    run: async (c) => {
      const boxes = await overview(c.db, c.userId, c.task.mailboxId ?? undefined, c.now);
      return boxes
        .map((b) => {
          const box = c.boxes.find((x) => x.id === b.mailboxId);
          const checks = b.handledBy
            ? `${b.handledBy} looks after the settings.`
            : b.checks
                .map(
                  (k) =>
                    `${k.name.toUpperCase()} ${k.state}: ${k.text}${k.state === "bad" && k.record ? ` Record: ${k.record.type} ${k.record.name} = ${k.record.value}` : ""}${k.state === "bad" && k.todo ? ` ${k.todo}` : ""}`,
                )
                .join("\n");
          const days = b.days?.map((d) => `${d.day}: ${d.used} of ${d.limit}`).join(", ");
          const n = b.numbers;
          return `${box?.address ?? b.domain}: ${states[b.state]}\n${checks}\n${days ? `Automatic mail planned and allowed: ${days}\n` : ""}Last 30 days: ${n.sent} sent, ${n.arrived} arrived, ${n.failed} not delivered, ${n.opened} opened, ${n.answered} answered.${b.held.length ? ` ${b.held.length} emails were moved to a later time.` : ""}`;
        })
        .join("\n\n");
    },
  }),

  never_write_to: agentTool({
    description:
      "The people and domains automatic mail never goes to. Look at the list, add to it, or take someone off when the person wants that.",
    input: z.object({
      add: z
        .array(addressOrDomain)
        .max(500)
        .optional()
        .describe("Addresses, or domains like example.com"),
      remove: z.array(addressOrDomain).max(100).optional(),
      note: z.string().max(300).optional(),
    }),
    label: ({ add = [], remove = [] }) =>
      add.length
        ? `Never write to ${add.length === 1 ? add[0] : `${add.length} addresses`}`
        : remove.length
          ? `Allow writing to ${remove.length === 1 ? remove[0] : `${remove.length} addresses`} again`
          : "Looking at the never write to list",
    // Taking someone off means that mail goes to them again.
    asks: "change",
    run: async (c, { add = [], remove = [], note }) => {
      if (add.length || remove.length) {
        const added = await addNever(
          c.db,
          c.userId,
          add.map((address) => ({ address: asEntry(address), why: "person" as const, note })),
        );
        let off = 0;
        for (const address of remove) if (await allowAgain(c.db, c.userId, address)) off++;
        if (!added && !off && remove.length) throw new ToolProblem("None of them is on the list.");
        return `Added ${added}, took off ${off}.`;
      }
      const all = await listNever(c.db, c.userId);
      const words = {
        failed: "could not be delivered",
        opted_out: "asked not to",
        person: "added by hand",
      };
      return (
        all
          .slice(0, 200)
          .map((n) => `${n.address}, ${words[n.why]}, ${localTime(n.createdAt, c.me.timeZone)}`)
          .join("\n") || "The list is empty."
      );
    },
  }),
};
