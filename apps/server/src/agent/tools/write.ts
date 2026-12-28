import { and, eq, inArray, like, ne, or } from "drizzle-orm";
import { z } from "zod";
import { fromLocal, localTime } from "../../ai/clock";
import { agentEvent, outgoing, type Person } from "../../db/schema";
import { ownedBy } from "../../mail/access";
import { listContacts } from "../../mail/contacts";
import { htmlToText, signatureHtml, textToHtml } from "../../mail/html";
import { queueDraft, saveDraft } from "../../mail/outbox";
import { getThread } from "../../mail/threads";
import { replyRecipients } from "../../mail/today";
import { columnName } from "../csv";
import { paceTimes } from "../pace";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../tool";
import { openTable, saveRow } from "./lists";
import { findThreads } from "./mail";

const address = (text: string) =>
  text.match(/[^\s<>,;"'()]+@[^\s<>,;"'()]+\.[^\s<>,;"'().]+/)?.[0]?.toLowerCase() ?? null;
const toPeople = (text: string, names: Map<string, string>): Person[] =>
  text.split(/[,;\n]/).flatMap((part) => {
    const found = address(part);
    if (!found) return [];
    const name = part
      .replace(/<[^>]*>/g, "")
      .replace(/["']/g, "")
      .trim();
    return { address: found, name: names.get(found) || (name.includes("@") ? "" : name) };
  });
/** Adds the name from the list, when the address stands alone. */
const addressed = (to = "", name = "") => {
  const found = address(to);
  return found && found === to.trim().toLowerCase() && name.trim()
    ? `${name.replace(/[<>,;"\n]/g, " ").trim()} <${found}>`
    : to;
};
const plainDashes = (text: string) => text.replace(/\s*\u2014\s*/g, ", ").trim();
const people = async (c: Context) =>
  new Map((await listContacts(c.db, c.userId)).map((p) => [p.address.toLowerCase(), p.name]));

/** Drafts that belong to this task or this person, by short ID. */
async function findDrafts(c: Context, refs: string[]) {
  const wanted = [
    ...new Set(refs.map((r) => r.replace(/[^\w-]/g, "")).filter((r) => r.length >= 8)),
  ];
  if (!wanted.length) return [];
  const found = await c.db
    .select()
    .from(outgoing)
    .where(
      and(
        ownedBy(c.db, c.userId, outgoing.mailboxId),
        inArray(outgoing.status, ["draft", "failed", "queued"]),
        or(...wanted.map((ref) => like(outgoing.id, `${ref.slice(0, 36)}%`))),
      ),
    );
  // In the order they were asked for, so a list goes out from top to bottom.
  return wanted.flatMap((ref) => found.find((d) => d.id.startsWith(ref)) ?? []);
}

const sendInput = z.object({
  drafts: z.array(z.string()).max(500).optional().describe("Draft IDs"),
  list: z.string().optional().describe("Or all drafts made from this list"),
  when: z.string().optional().describe("YYYY-MM-DDTHH:MM to start later. Leave out to start now"),
  spread: z
    .boolean()
    .optional()
    .describe("Spread over the day at the person's own pace. Always on for more than 10"),
});
type SendInput = z.infer<typeof sendInput>;

async function planSending(c: Context, { drafts = [], list, when, spread }: SendInput) {
  const refs = list
    ? (await openTable(c, list)).rows.flatMap((r) => (r.draft ? [r.draft] : []))
    : drafts;
  const found = (await findDrafts(c, refs)).filter((d) => d.status !== "queued");
  // Nobody gets two emails from one task, however often it tries.
  const before = await c.db
    .select({ to: outgoing.to })
    .from(outgoing)
    .where(
      and(eq(outgoing.taskId, c.task.id), inArray(outgoing.status, ["queued", "sending", "sent"])),
    );
  const had = new Set(before.flatMap((o) => o.to.map((p) => p.address.toLowerCase())));
  const twice: string[] = [];
  const ready = found.filter((d) => {
    const key = d.to[0]?.address.toLowerCase();
    if (!key) return false;
    if (d.threadId) return true;
    if (had.has(key)) {
      twice.push(key);
      return false;
    }
    had.add(key);
    return true;
  });
  const start = when ? fromLocal(when, c.me.timeZone) : null;
  if (when && !(start && start > c.now))
    throw new ToolProblem("Give a time in the future as when, or leave it out.");
  const slow = spread || ready.length > 10;
  const times = slow
    ? await paceTimes(c, ready.length, start ?? c.now)
    : ready.map(() => start ?? undefined);
  return { ready, times, twice };
}

/** Addresses the person never gave and never wrote with, so a page or a stranger may have. */
async function strangers(c: Context, to: string[]) {
  const [known, events] = await Promise.all([
    people(c),
    c.db
      .select()
      .from(agentEvent)
      .where(and(eq(agentEvent.taskId, c.task.id), ne(agentEvent.kind, "agent"))),
  ]);
  const { readFile } = await import("../../mail/files");
  const files = await Promise.all(
    events.flatMap((e) => e.fileIds).map((id) => readFile(c.db, c.userId, id)),
  );
  const given = [
    ...events.filter((e) => e.kind === "person").map((e) => e.text),
    ...files.map((f) => f?.data.toString("utf8") ?? ""),
  ]
    .join("\n")
    .toLowerCase();
  return to.filter((a) => !known.has(a) && !given.includes(a));
}
const addresses = (list: { to: Person[]; cc: Person[]; bcc: Person[] }[]) => [
  ...new Set(list.flatMap((d) => [...d.to, ...d.cc, ...d.bcc].map((p) => p.address.toLowerCase()))),
];

export const writeTools: Toolbox = {
  write_drafts: agentTool({
    description:
      "Write emails and save them as drafts. Nothing is sent. For an answer, give reply_to with the conversation ID and leave out to and subject: it goes to everyone in it. Write the complete text with greeting and sign-off.",
    input: z.object({
      emails: z
        .array(
          z.object({
            to: z
              .string()
              .optional()
              .describe(
                "With the name when you know it: Maya Chen <maya@x.example>. Several with commas",
              ),
            cc: z.string().optional(),
            subject: z.string().optional(),
            text: z.string().min(1),
            reply_to: z.string().optional(),
            from: z.string().optional().describe("Which of their mailboxes, by name or address"),
          }),
        )
        .min(1)
        .max(50),
    }),
    label: ({ emails }) =>
      emails.length === 1
        ? `Writing ${emails[0]?.reply_to ? "a reply" : `to ${emails[0]?.to ?? "someone"}`}`
        : `Writing ${emails.length} emails`,
    run: async (c, { emails }, call) => {
      const names = await people(c);
      const lines: string[] = [];
      for (const [i, email] of emails.entries()) {
        const made = await writeOne(c, names, email, `${call.id}-${i}`);
        lines.push(
          typeof made === "string"
            ? `${i + 1}. Not saved: ${made}`
            : `${i + 1}. Draft ${short(made.id)} to ${made.to.map((p) => p.address).join(", ")}, "${made.subject}"`,
        );
      }
      return lines.join("\n");
    },
    repeatable: true,
  }),

  drafts_from_list: agentTool({
    description:
      "Make one draft for each row of a list, from columns that hold the address, subject and text. Rows that have a draft are skipped. Adds a column draft with the ID.",
    input: z.object({
      list: z.string(),
      to: z.string().describe("Column with the address"),
      subject: z.string().describe("Column with the subject"),
      text: z.string().describe("Column with the full text"),
      from: z.string().optional().describe("Which of their mailboxes, by name or address"),
    }),
    label: ({ list }) => `Making drafts from ${list}`,
    repeatable: true,
    run: async (c, input, call) => {
      const table = await openTable(c, input.list);
      const [to, subject, text] = [input.to, input.subject, input.text].map(columnName) as [
        string,
        string,
        string,
      ];
      for (const name of [to, subject, text])
        if (!table.columns.includes(name))
          throw new ToolProblem(
            `There is no column ${name}. There are: ${table.columns.join(", ")}.`,
          );
      const names = await people(c);
      const nameColumn = table.columns.find((n) => /^(full_)?name$/.test(n));
      const problems: string[] = [];
      let made = 0;
      for (const [i, row] of table.rows.entries()) {
        c.signal.throwIfAborted();
        if (row.draft) continue;
        const draft = await writeOne(
          c,
          names,
          {
            to: addressed(row[to], nameColumn && row[nameColumn]),
            subject: row[subject],
            text: row[text] ?? "",
            from: input.from,
          },
          `${call.id}-${i}`,
        );
        if (typeof draft === "string") problems.push(`row ${i + 1}: ${draft}`);
        else {
          made++;
          await saveRow(c, table.id, i, { ...row, draft: short(draft.id) });
        }
        if (i % 10 === 9) await call.progress(i + 1, table.rows.length);
      }
      const { agentTable } = await import("../../db/schema");
      await c.db
        .update(agentTable)
        .set({ columns: [...new Set([...table.columns, "draft"])] })
        .where(eq(agentTable.id, table.id));
      return `Made ${made} drafts.${problems.length ? ` Not for ${problems.length} rows: ${problems.slice(0, 10).join("; ")}.` : ""}`;
    },
  }),

  send_drafts: agentTool({
    description:
      "Send drafts, now or later. More than 10 are spread at the pace the person chose, and stop by themselves when addresses bounce. Nobody gets two emails from one task.",
    input: sendInput,
    label: ({ drafts, list }) =>
      list
        ? `Send the emails from ${list}`
        : `Send ${drafts?.length ?? 0} email${drafts?.length === 1 ? "" : "s"}`,
    asks: "sending",
    preview: async (c, input) => {
      const { ready, times, twice } = await planSending(c, input);
      return {
        emails: ready.map((d, i) => ({
          id: d.id,
          to: d.to,
          cc: d.cc,
          subject: d.subject,
          text: htmlToText(d.html),
          sendAt: times[i] ?? null,
        })),
        twice,
        strangers: await strangers(c, addresses(ready)),
      };
    },
    unsure: async (c, input) => {
      const { ready } = await planSending(c, input);
      return (await strangers(c, addresses(ready))).length > 0;
    },
    repeatable: true,
    run: async (c, input) => {
      const { ready, times, twice } = await planSending(c, input);
      if (!ready.length)
        throw new ToolProblem(
          twice.length
            ? "Everyone on it already gets an email from this task."
            : "There are no drafts with those IDs that can be sent.",
        );
      for (const [i, draft] of ready.entries()) {
        await c.db.update(outgoing).set({ taskId: c.task.id }).where(eq(outgoing.id, draft.id));
        await queueDraft(c.db, c.userId, draft.id, times[i]);
      }
      const last = times.at(-1);
      return `${ready.length} on their way${last ? `, the last one on ${localTime(last, c.me.timeZone)}` : ` after ${c.prefs.undoSeconds} seconds in which the person can take them back`}.${twice.length ? ` Skipped, because they already get one: ${twice.join(", ")}.` : ""}`;
    },
  }),
};

type Email = {
  to?: string;
  cc?: string;
  subject?: string;
  text: string;
  reply_to?: string;
  from?: string;
};
/** Saves one draft. The ID comes from the call, so repeating it changes the same draft. */
async function writeOne(c: Context, names: Map<string, string>, email: Email, seed: string) {
  const text = plainDashes(email.text);
  if (!text) return "the text is empty";
  const digest = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed)),
  ).toString("hex");
  const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const base = { id, bcc: [], track: c.prefs.trackByDefault };
  if (email.reply_to) {
    const [row] = await findThreads(c, [email.reply_to]);
    const found = row && (await getThread(c.db, c.userId, row.id));
    const last = found?.messages.at(-1);
    const box = c.boxes.find((b) => b.id === found?.mailboxId);
    if (!found || !last || !box) return "there is no conversation with that ID";
    const { to, cc } = replyRecipients(last, box.address);
    const subject = /^re:/i.test(found.subject) ? found.subject : `Re: ${found.subject}`;
    const html = textToHtml(text) + signatureHtml(box.signature);
    const saved = await saveDraft(c.db, c.userId, {
      ...base,
      mailboxId: box.id,
      threadId: found.id,
      to,
      cc,
      subject,
      html,
    });
    return saved ?? "it could not be saved";
  }
  const to = toPeople(email.to ?? "", names);
  if (!to.length) return "there is no full email address";
  const wanted = email.from?.toLowerCase();
  const box = wanted
    ? c.boxes.find((b) => [b.label.toLowerCase(), b.address.toLowerCase()].includes(wanted))
    : c.boxes[0];
  if (!box) return `there is no mailbox ${email.from}`;
  const saved = await saveDraft(c.db, c.userId, {
    ...base,
    mailboxId: box.id,
    to,
    cc: toPeople(email.cc ?? "", names),
    subject: plainDashes(email.subject ?? ""),
    html: textToHtml(text) + signatureHtml(box.signature),
  });
  return saved ?? "it could not be saved";
}
