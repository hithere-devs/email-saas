import { and, eq, like, or } from "drizzle-orm";
import { z } from "zod";
import { fromLocal, localTime } from "../../ai/clock";
import { matchRule } from "../../ai/prepare";
import { forPerson } from "../../ai/priority";
import { asEmails, clip, quote } from "../../ai/prompt";
import {
  activity,
  attachment,
  type Lane,
  message,
  type RuleAction,
  thread,
  type Undo,
} from "../../db/schema";
import { boxesWithOwnMarks, inView, may, type Right } from "../../mail/access";
import { describeAction, saveRule } from "../../mail/autopilot-rules";
import { listContacts } from "../../mail/contacts";
import { searchMail } from "../../mail/search";
import {
  getThread,
  listThreads,
  recentInbox,
  type ThreadPatch,
  threadViews,
  updateThreads,
} from "../../mail/threads";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../tool";

/** Finds conversations by the short IDs the model was given, as far as the person may use them. */
export async function findThreads(
  { db, userId }: Pick<Context, "db" | "userId">,
  refs: string[],
  right: Right = "read",
) {
  const wanted = [
    ...new Set(refs.map((r) => r.replace(/[^\w-]/g, "")).filter((r) => r.length >= 8)),
  ];
  if (!wanted.length) return [];
  return db
    .select()
    .from(thread)
    .where(
      and(
        may(userId, right, thread.mailboxId),
        or(...wanted.map((ref) => like(thread.id, `${ref.slice(0, 36)}%`))),
      ),
    );
}
const boxName = ({ boxes }: Context, id: string) =>
  boxes.length > 1 ? ` mailbox="${quote(boxes.find((b) => b.id === id)?.label ?? "")}"` : "";

const changes = {
  done: ["Mark done", { status: "done" }],
  reopen: ["Move back to the inbox", { status: "inbox" }],
  star: ["Star", { starred: true }],
  unstar: ["Remove the star", { starred: false }],
  mark_read: ["Mark read", { unread: false }],
  mark_unread: ["Mark unread", { unread: true }],
  move_to_reply: ["Move to Reply", { lane: "reply" }],
  move_to_waiting: ["Move to Waiting", { lane: "waiting" }],
  move_to_read: ["Move to Read", { lane: "read" }],
  move_to_rest: ["Move to Rest", { lane: "rest" }],
} as const satisfies Record<string, readonly [string, ThreadPatch & { lane?: Lane }]>;
const kinds = ["label", "snooze", ...Object.keys(changes)];
const NONE =
  "There are no conversations with those IDs that the person may change. In some shared mailboxes they can only read.";
const plural = (n: number) => `${n} conversation${n === 1 ? "" : "s"}`;

export const mailTools: Toolbox = {
  search_mail: agentTool({
    description:
      "Search all mail by words. Supports from:, to:, has:attachment, is:unread, before:YYYY-MM-DD and after:YYYY-MM-DD. Gives IDs to use with other tools.",
    input: z.object({ query: z.string() }),
    label: ({ query }) => `Searching mail for ${query}`,
    repeatable: true,
    run: async (c, { query }) => {
      const hits = await searchMail(c.db, c.userId, query, {
        embed: c.embed,
        limit: 20,
        mailboxId: c.task.mailboxId ?? undefined,
      });
      return (
        hits
          .map(
            (h) =>
              `<email id="${short(h.threadId)}"${boxName(c, h.mailboxId)} from="${quote(h.from.name)} (${h.from.address})" sent="${localTime(h.sentAt, c.me.timeZone)}" subject="${quote(h.subject)}">${quote(clip(h.text, 400))}</email>`,
          )
          .join("\n") || "Nothing found. Try fewer or other words."
      );
    },
  }),

  list_mail: agentTool({
    description:
      "List conversations in a place, newest first. Lanes of the inbox: reply (the person must act), waiting (for someone else), read, rest (newsletters, offers). Also snoozed, starred, sent, done, trash.",
    input: z.object({ place: z.enum(threadViews), page: z.number().int().min(1).optional() }),
    label: ({ place }) => `Looking through ${place}`,
    repeatable: true,
    run: async (c, { place, page = 1 }) => {
      const mailboxId = c.task.mailboxId ?? undefined;
      let cursor: { at: Date; id: string } | null | undefined;
      let found = await listThreads(c.db, c.userId, { view: place, mailboxId });
      for (let i = 1; i < page && found.nextCursor; i++) {
        cursor = found.nextCursor;
        found = await listThreads(c.db, c.userId, { view: place, mailboxId, cursor });
      }
      const rows = found.threads.map((t) => {
        const who = t.people.map((p) => `${p.name} (${p.address})`).slice(0, 3);
        const due = t.dueAt ? ` due="${localTime(t.dueAt, c.me.timeZone)}"` : "";
        return `<email id="${short(t.id)}"${boxName(c, t.mailboxId)} with="${quote(who.join(", "))}" last="${localTime(t.lastMessageAt, c.me.timeZone)}"${due} subject="${quote(t.subject)}">${quote(clip(t.ask ?? t.summary ?? t.snippet, 160))}</email>`;
      });
      return (
        `${rows.join("\n") || "Nothing there."}` +
        (found.nextCursor ? `\nThere is more. Ask for page ${page + 1}.` : "")
      );
    },
  }),

  read_mail: agentTool({
    description: "Read whole conversations by ID, with their files listed.",
    input: z.object({ ids: z.array(z.string()).min(1).max(8) }),
    label: ({ ids }) => `Reading ${plural(ids.length)}`,
    repeatable: true,
    run: async (c, { ids }) => {
      const found = await findThreads(c, ids);
      const all = await Promise.all(found.map((t) => getThread(c.db, c.userId, t.id)));
      const length = Math.max(1500, 12_000 / Math.max(1, all.length));
      return (
        all
          .flatMap((t) => {
            if (!t) return [];
            const files = t.messages.flatMap((m) => m.attachments).filter((f) => f.downloadable);
            const list = files.map((f) => `${short(f.id)} ${f.name}`).join("; ");
            return `Conversation ${short(t.id)}, "${quote(t.subject)}"${list ? `, files: ${quote(list)}` : ""}\n${asEmails(t.messages, c.me.timeZone, 10, length)}`;
          })
          .join("\n\n") || "There are no conversations with those IDs."
      );
    },
  }),

  file_mail: agentTool({
    description:
      "File conversations: done, reopen, star, unstar, mark_read, mark_unread, label, snooze, or move to a lane. All of it can be undone by the person.",
    input: z.object({
      ids: z.array(z.string()).min(1).max(200),
      change: z.enum(kinds),
      label: z.string().max(40).optional().describe("For label: its name"),
      until: z.string().optional().describe("For snooze: YYYY-MM-DDTHH:MM"),
    }),
    label: ({ ids, change }) =>
      `${changes[change as keyof typeof changes]?.[0] ?? (change === "label" ? "Label" : "Snooze")}: ${plural(ids.length)}`,
    asks: "change",
    preview: async (c, { ids }) => ({ mail: (await findThreads(c, ids, "answer")).map(shown) }),
    repeatable: true,
    run: async (c, { ids, change, label, until }) => {
      const found = await findThreads(c, ids, "answer");
      if (!found.length) throw new ToolProblem(NONE);
      const simple = changes[change as keyof typeof changes];
      const wake = until ? fromLocal(until, c.me.timeZone) : null;
      if (change === "snooze" && !(wake && wake > c.now))
        throw new ToolProblem("Give a time in the future as until.");
      if (change === "label" && !label?.trim()) throw new ToolProblem("Give the label a name.");
      const patchFor = (t: (typeof found)[number]): ThreadPatch =>
        simple
          ? simple[1]
          : change === "snooze"
            ? { snoozedUntil: wake }
            : { labels: [...new Set([...t.labels, (label as string).trim()])] };
      const title = simple?.[0] ?? (change === "snooze" ? "Snoozed" : `Label "${label?.trim()}"`);
      const ownMarks = await boxesWithOwnMarks(c.db, c.userId);
      for (const t of found) {
        const patch = patchFor(t);
        await updateThreads(c.db, c.userId, [t.id], patch);
        // Their own mark in a shared mailbox is nothing the mailbox could undo.
        const personal = ownMarks.has(t.mailboxId) && ("unread" in patch || "starred" in patch);
        if (personal) continue;
        const keys = Object.keys(patch).filter((k) => k !== "snoozedUntil") as (keyof Undo)[];
        const before = Object.fromEntries(keys.map((k) => [k, t[k]])) as Undo;
        await c.db
          .insert(activity)
          .values({ threadId: t.id, text: `${title}, by the agent`, before });
      }
      const missing = new Set(ids).size - found.length;
      return `Done for ${plural(found.length)}.${missing > 0 ? ` ${missing} IDs were not found.` : ""}`;
    },
  }),

  make_rule: agentTool({
    description:
      "Make a standing rule for mail that arrives from now on: file it, star it, label it or move it to a lane. For mail that is already there, use file_mail.",
    input: z.object({
      rule: z.string().min(3).max(300).describe("In the person's words, with any exception"),
      from_address: z.email().optional().describe("Only when it is about one sender"),
      done: z.boolean().optional(),
      star: z.boolean().optional(),
      lane: z.enum(["reply", "waiting", "read", "rest"]).optional(),
      label: z.string().min(1).max(40).optional(),
    }),
    label: ({ rule }) => `Make a rule: ${rule}`,
    asks: "sending",
    preview: async (c, input) => {
      const action = ruleAction(input);
      const recent = await recentInbox(c.db, c.userId, c.task.mailboxId ?? undefined);
      const from = input.from_address?.toLowerCase();
      const matches = from
        ? recent.filter((t) => t.people.some((p) => p.address.toLowerCase() === from))
        : (
            await forPerson(() =>
              matchRule(
                c.model,
                input.rule,
                recent.map((t) => ({
                  from: t.people[0] ?? { name: "", address: "" },
                  subject: t.subject,
                  gist: t.summary ?? t.snippet,
                })),
              ),
            )
          ).flatMap((index) => recent[index] ?? []);
      return {
        rule: {
          text: input.rule,
          fromAddress: from ?? null,
          action,
          actionLabel: describeAction(action),
        },
        matches: matches.map(({ id, subject, people, lastMessageAt }) => ({
          id,
          subject,
          people,
          lastMessageAt,
        })),
      };
    },
    run: async (c, input) => {
      const saved = await saveRule(c.db, c.userId, {
        text: input.rule.trim(),
        fromAddress: input.from_address?.toLowerCase() ?? null,
        action: ruleAction(input),
        applyTo: [],
        mailboxId: c.task.mailboxId,
      });
      if (!saved) throw new ToolProblem("They may not make rules for that shared mailbox.");
      return "The rule is on. The person can change it on the Autopilot page.";
    },
  }),

  trash_mail: agentTool({
    description: "Move conversations to trash. Only when the person wants them deleted.",
    input: z.object({ ids: z.array(z.string()).min(1).max(200) }),
    label: ({ ids }) => `Move ${plural(ids.length)} to trash`,
    asks: "sending",
    preview: async (c, { ids }) => ({ mail: (await findThreads(c, ids, "answer")).map(shown) }),
    repeatable: true,
    run: async (c, { ids }) => {
      const found = await findThreads(c, ids, "answer");
      if (!found.length) throw new ToolProblem(NONE);
      await updateThreads(
        c.db,
        c.userId,
        found.map((t) => t.id),
        { status: "trash" },
      );
      return `Moved ${plural(found.length)} to trash.`;
    },
  }),

  list_people: agentTool({
    description:
      "The people they have written with, by name and address. Filter with part of either.",
    input: z.object({ filter: z.string().optional() }),
    label: ({ filter }) => (filter ? `Looking up ${filter}` : "Looking through contacts"),
    repeatable: true,
    run: async (c, { filter = "" }) => {
      const wanted = filter.toLowerCase();
      const people = await listContacts(c.db, c.userId, c.task.mailboxId ?? undefined);
      const fit = people.filter((p) => `${p.name} ${p.address}`.toLowerCase().includes(wanted));
      return (
        fit
          .slice(0, 100)
          .map((p) => `${quote(p.name)} <${p.address}>`)
          .join("\n") || "Nobody fits."
      );
    },
  }),
};
const ruleAction = (input: {
  done?: boolean;
  star?: boolean;
  lane?: Lane;
  label?: string;
}): RuleAction => {
  const action: RuleAction = {
    ...(input.done && { status: "done" }),
    ...(input.star && { starred: true }),
    ...(input.lane && { lane: input.lane }),
    ...(input.label && { label: input.label.trim() }),
  };
  if (!Object.keys(action).length)
    throw new ToolProblem("Say what the rule does: done, star, lane or label.");
  return action;
};
const shown = (t: typeof thread.$inferSelect) => ({
  id: t.id,
  subject: t.subject,
  from: t.people[0]?.name || t.people[0]?.address || "",
});

/** The files in their mail, found by the short ID that reading a conversation gives. */
export async function findMailFile(c: Context, ref: string) {
  const [found] = await c.db
    .select({ id: attachment.id })
    .from(attachment)
    .innerJoin(message, eq(message.id, attachment.messageId))
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(and(inView(c.db, c.userId, undefined, thread.mailboxId), like(attachment.id, `${ref}%`)))
    .limit(1);
  return found?.id ?? null;
}
