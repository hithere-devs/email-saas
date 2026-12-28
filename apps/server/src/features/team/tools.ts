import { z } from "zod";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../../agent/tool";
import { localTime } from "../../ai/clock";
import { clip, quote } from "../../ai/prompt";
import { listTeam } from "./list";
import { type Mate, teams } from "./people";
import { assignMany, TeamProblem, writeNote } from "./work";

const plural = (n: number) => `${n} conversation${n === 1 ? "" : "s"}`;

async function findPerson(c: Context, who: string): Promise<Mate> {
  const people = (await teams(c.db, c.userId)).flatMap((t) => t.people);
  const wanted = who.trim().toLowerCase().replace(/^@/, "");
  const fit = (p: Mate) =>
    wanted === "me"
      ? p.userId === c.userId
      : [p.name, p.email].some((n) => n.toLowerCase() === wanted) ||
        p.name.toLowerCase().split(" ")[0] === wanted;
  const found = [...new Map(people.filter(fit).map((p) => [p.userId, p])).values()];
  const names = [...new Set(people.map((p) => p.name))].join(", ");
  if (!found[0]) throw new ToolProblem(`Nobody is called ${who} there. There are: ${names}.`);
  if (found[1]) throw new ToolProblem(`Several people are called ${who}. Give the whole name.`);
  return found[0];
}

// Loaded when used, because the mail tools and this file would otherwise need each other to start.
const threadsFor = async (c: Context, ids: string[], right: "read" | "answer") =>
  (await import("../../agent/tools/mail")).findThreads(c, ids, right);

/** What the agent can do with it, while it is on. */
export const teamTools: Toolbox = {
  list_team_mail: agentTool({
    description:
      "List conversations of shared mailboxes by who has them: mine, nobody (wants an answer and nobody has it), all, late (waited too long), mentions (notes that name the person). Also says who works there.",
    input: z.object({
      show: z.enum(["mine", "nobody", "all", "late", "mentions"]),
      state: z.enum(["open", "waiting", "closed"]).optional().describe("Open unless given"),
      person: z.string().optional().describe("Only what this person has, by name"),
    }),
    label: ({ show }) => `Looking through shared mail: ${show}`,
    repeatable: true,
    run: async (c, { show, state, person }) => {
      const mate = person ? await findPerson(c, person) : null;
      const open = await teams(c.db, c.userId);
      if (!open.length) return "There is no shared mailbox.";
      const found = await listTeam(c.db, c.userId, {
        tab: show,
        state,
        person: mate?.userId,
        mailboxId: c.task.mailboxId ?? undefined,
        now: c.now,
      });
      const nameOf = (id: string | null) =>
        open.flatMap((t) => t.people).find((p) => p.userId === id)?.name ?? "nobody";
      const lines = found.threads.map(
        (t) =>
          `<email id="${short(t.id)}" mailbox="${quote(open.find((o) => o.box.id === t.mailboxId)?.box.label ?? "")}" has_it="${quote(nameOf(t.holder))}" state="${t.state}"${t.late ? ' late="yes"' : ""} with="${quote(t.people.map((p) => p.name || p.address).join(", "))}" last="${localTime(t.lastMessageAt, c.me.timeZone)}" subject="${quote(t.subject)}">${quote(clip(t.ask ?? t.summary ?? t.snippet, 160))}</email>`,
      );
      const people = open
        .map((t) => `${quote(t.box.label)}: ${t.people.map((p) => quote(p.name)).join(", ")}`)
        .join("; ");
      return `${lines.join("\n") || "Nothing there."}${found.nextCursor ? "\nThere are more, older ones." : ""}\nWho works there: ${people}`;
    },
  }),

  assign_conversation: agentTool({
    description:
      "Give conversations of a shared mailbox to someone who works in it, by name, or to me (the person) or nobody. The one who gets it is told.",
    input: z.object({
      ids: z.array(z.string()).min(1).max(100),
      to: z.string().describe("A name, me, or nobody"),
    }),
    label: ({ ids, to }) => `Give ${plural(ids.length)} to ${to}`,
    asks: "change",
    repeatable: true,
    run: async (c, { ids, to }) => {
      const mate = /^(nobody|none)$/i.test(to.trim()) ? null : await findPerson(c, to);
      const found = await threadsFor(c, ids, "answer");
      if (!found.length)
        throw new ToolProblem("There are no conversations with those IDs that they may hand out.");
      const changed = await assignMany(
        c.db,
        c.userId,
        found.map((t) => t.id),
        mate?.userId ?? null,
      ).catch((error) => {
        throw error instanceof TeamProblem ? new ToolProblem(error.message) : error;
      });
      return `${plural(changed)} now with ${mate?.name ?? "nobody"}.${changed < ids.length ? ` ${ids.length - changed} already were, or are not in a shared mailbox.` : ""}`;
    },
  }),

  note_on_conversation: agentTool({
    description:
      "Write a note on a conversation of a shared mailbox, for the people who work in it. It never leaves the app. Name someone with @ and their name to tell them.",
    input: z.object({ id: z.string(), text: z.string().min(1).max(5000) }),
    label: () => "Write a note for the others",
    asks: "change",
    preview: async (_c, { text }) => ({ note: text }),
    run: async (c, { id, text }) => {
      const [found] = await threadsFor(c, [id], "read");
      const saved = found && (await writeNote(c.db, c.userId, found.id, text.trim()));
      if (!saved)
        throw new ToolProblem(
          "There is no such conversation in a shared mailbox, or they may not write notes there.",
        );
      return `The note is there.${saved.mentions.length ? ` ${saved.mentions.length} told.` : ""}`;
    },
  }),
};
