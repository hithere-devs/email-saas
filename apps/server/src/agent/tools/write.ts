import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { z } from "zod";
import { fromLocal, localTime } from "../../ai/clock";
import { quote } from "../../ai/prompt";
import { outgoing, type Person, thread } from "../../db/schema";
import { onNeverList } from "../../features/health/never";
import { may, writtenBy } from "../../mail/access";
import { listContacts } from "../../mail/contacts";
import { htmlToText, signatureHtml, textToHtml } from "../../mail/html";
import { discardDraft, queueDraft, saveDraft } from "../../mail/outbox";
import { listSent, sentFilters } from "../../mail/sent";
import { getThread } from "../../mail/threads";
import { replyRecipients } from "../../mail/today";
import { checkDrafts, sendBack } from "../check";
import { columnName } from "../csv";
import { named, wroteTo } from "../outside";
import { paceTimes } from "../pace";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../tool";
import { spendGrant } from "./agree";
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
        writtenBy(c.db, c.userId),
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
  const never = new Set(
    (await onNeverList(c.db, c.userId, addresses(found))).map(({ address }) => address),
  );
  const ready = found.filter((d) => {
    if ([...d.to, ...d.cc, ...d.bcc].some((p) => never.has(p.address.toLowerCase()))) return false;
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
    ? await paceTimes(c, ready, start ?? c.now)
    : ready.map(() => start ?? undefined);
  return { ready, times, twice, never: [...never] };
}

/** Addresses the person never gave and never wrote to, so a page or a stranger may have. */
async function strangers(c: Context, to: string[]) {
  if (!to.length) return [];
  const [known, given] = await Promise.all([wroteTo(c, to), named(c, to)]);
  return to.filter((a) => !known.has(a) && !given.has(a));
}
/** What a yes to the plan covers: these people, this many, and nobody else. */
async function isAgreed(c: Context, ready: { to: Person[]; cc: Person[]; bcc: Person[] }[]) {
  const { grant } = c.task;
  if (!grant || !ready.length || ready.length > grant.send) return false;
  const all = addresses(ready);
  const given = await named(c, all);
  return all.every((a) => grant.to.includes(a) || given.has(a));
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
      let saved = 0;
      for (const [i, email] of emails.entries()) {
        const made = await writeOne(c, names, email, `${call.id}-${i}`);
        if (typeof made !== "string") saved++;
        lines.push(
          typeof made === "string"
            ? `${i + 1}. Not saved: ${made}`
            : `${i + 1}. Draft ${short(made.id)} to ${made.to.map((p) => p.address).join(", ")}, "${made.subject}"`,
        );
      }
      if (!saved) throw new ToolProblem(lines.join("\n"));
      return lines.join("\n");
    },
    repeatable: true,
  }),

  change_drafts: agentTool({
    description:
      "Correct drafts you wrote, by ID, when the person wants something different. Give only what changes. With discard, throw away drafts of this task that are no longer needed. Never write a second draft for the same email.",
    input: z.object({
      changes: z
        .array(
          z.object({
            id: z.string(),
            subject: z.string().optional(),
            text: z.string().optional(),
            to: z.string().optional(),
          }),
        )
        .max(100)
        .optional(),
      discard: z.array(z.string()).max(500).optional(),
    }),
    label: ({ changes = [], discard = [] }) =>
      changes.length
        ? `Correcting ${changes.length} draft${changes.length === 1 ? "" : "s"}`
        : `Throwing away ${discard.length} draft${discard.length === 1 ? "" : "s"}`,
    repeatable: true,
    run: async (c, { changes = [], discard = [] }) => {
      const names = await people(c);
      const lines: string[] = [];
      for (const change of changes) {
        const [draft] = await findDrafts(c, [change.id]);
        if (!draft || draft.status === "queued") {
          lines.push(`${change.id}: there is no such draft`);
          continue;
        }
        const box = c.boxes.find((b) => b.id === draft.mailboxId);
        const to = change.to && !draft.threadId ? toPeople(change.to, names) : draft.to;
        const text = change.text === undefined ? null : plainDashes(change.text);
        if (!to.length || text === "") {
          lines.push(
            `${change.id}: not changed, ${to.length ? "the text" : "the address"} is empty`,
          );
          continue;
        }
        const {
          taskId: _,
          status: __,
          sendAt: ___,
          claimedAt: ____,
          error,
          updatedAt,
          ...kept
        } = draft;
        await saveDraft(c.db, c.userId, {
          ...kept,
          to,
          ...(change.subject && { subject: plainDashes(change.subject) }),
          ...(text && { html: textToHtml(text) + signatureHtml(box?.signature ?? "") }),
        });
        if (text)
          await c.db.update(outgoing).set({ written: text }).where(eq(outgoing.id, draft.id));
        lines.push(`${change.id}: changed`);
      }
      // Only its own. What the person wrote stays, whatever the model thinks.
      const gone = (await findDrafts(c, discard)).filter(
        (d) => d.taskId === c.task.id && d.status !== "queued",
      );
      for (const { id } of gone) await discardDraft(c.db, c.userId, id);
      if (discard.length) lines.push(`Threw away ${gone.length} of ${discard.length}.`);
      return lines.join("\n") || "Nothing to change.";
    },
  }),

  check_sent: agentTool({
    description:
      "See what became of sent mail: delivered or not and why, opened, clicked, answered. Opens are estimates, and only known for tracked mail.",
    input: z.object({
      show: z.enum(sentFilters).describe("unopened: tracked mail that nobody opened yet"),
      this_task: z.boolean().optional().describe("Only mail this task sent"),
    }),
    label: () => "Checking what became of sent mail",
    repeatable: true,
    run: async (c, { show, this_task }) => {
      const { mails, nextCursor } = await listSent(c.db, c.userId, {
        filter: show,
        mailboxId: c.task.mailboxId ?? undefined,
        taskId: this_task ? c.task.id : undefined,
        now: c.now,
      });
      const lines = mails.map((m) => {
        const times = m.opens > 0 ? `, opened ${m.opens} times` : m.tracked ? "" : ", not tracked";
        const why = m.delivery.map((d) => `${d.address}: ${d.reason}`).join("; ");
        return `${short(m.threadId)} to ${m.to.map((p) => p.address).join(", ")}, "${quote(m.subject)}", ${localTime(m.sentAt, c.me.timeZone)}: ${m.state}${times}${why ? ` (${why})` : ""}`;
      });
      return `${lines.join("\n") || "None."}${nextCursor ? "\nThere are more, older ones." : ""}`;
    },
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
      const { ready, times, twice, never } = await planSending(c, input);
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
        never,
        strangers: await strangers(c, addresses(ready)),
        checked: (await checkDrafts(c, ready)).map(({ id, findings, unread }) => ({
          id,
          findings,
          unread,
        })),
      };
    },
    check: async (c, input) => sendBack(c, (await planSending(c, input)).ready),
    unsure: async (c, input) => {
      const { ready } = await planSending(c, input);
      if ((await checkDrafts(c, ready)).some((k) => k.findings.length || k.unread)) return true;
      if (await isAgreed(c, ready)) return false;
      const all = addresses(ready);
      if ((await strangers(c, all)).length) return true;
      // The person named everyone in this task themselves, so nobody else chose them.
      const given = await named(c, all);
      return c.task.outside && all.some((a) => !given.has(a));
    },
    agreed: async (c, input) => {
      if (c.prefs.agentAsks === "sending" || c.prefs.agentAsks === "always")
        return isAgreed(c, (await planSending(c, input)).ready);
      // Never means never, for people they named or agreed to. The others are asked about above.
      return true;
    },
    repeatable: true,
    run: async (c, input) => {
      const { ready, times, twice, never } = await planSending(c, input);
      if (!ready.length)
        throw new ToolProblem(
          never.length
            ? `Nothing to send. On the person's never write to list: ${never.join(", ")}.`
            : twice.length
              ? "Everyone on it already gets an email from this task."
              : "There are no drafts with those IDs that can be sent.",
        );
      let held = 0;
      for (const [i, draft] of ready.entries()) {
        await c.db.update(outgoing).set({ taskId: c.task.id }).where(eq(outgoing.id, draft.id));
        const queued = await queueDraft(c.db, c.userId, draft.id, times[i]);
        if (queued?.status === "held") held++;
      }
      await spendGrant(c, { send: ready.length });
      if (held)
        return `${held} of ${ready.length} wait until someone else who works in that shared mailbox says yes. Tell the person.`;
      const last = times.at(-1);
      return `${ready.length} on their way${last ? `, the last one on ${localTime(last, c.me.timeZone)}` : ` after ${c.prefs.undoSeconds} seconds in which the person can take them back`}.${twice.length ? ` Skipped, because they already get one: ${twice.join(", ")}.` : ""}${never.length ? ` Skipped, because they are on the never write to list: ${never.join(", ")}.` : ""}`;
    },
  }),
};

/** People whose name has all of these words. */
function byName(text: string, names: Map<string, string>): Person[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return [];
  return [...names]
    .filter(([, name]) => {
      const parts = name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
      return words.every((word) => parts.includes(word));
    })
    .map(([address, name]) => ({ address, name }))
    .slice(0, 6);
}
/** The latest conversation with this person that has the same subject. */
async function conversationWith(c: Context, to: Person[], subject = "") {
  const bare = (text: string) =>
    text
      .replace(/^((re|fwd?|aw)\s*:\s*)+/i, "")
      .trim()
      .toLowerCase();
  const [first] = to;
  if (!first || to.length > 1) return undefined;
  const [found] = await c.db
    .select({ id: thread.id })
    .from(thread)
    .where(
      and(
        may(c.userId, "answer", thread.mailboxId),
        inArray(thread.status, ["inbox", "done"]),
        sql`lower(regexp_replace(${thread.subject}, '^((re|fwd?|aw)\\s*:\\s*)+', '', 'i')) = ${bare(subject)}`,
        sql`exists (select 1 from jsonb_array_elements(${thread.people}) p
          where lower(p.value ->> 'address') = ${first.address.toLowerCase()})`,
      ),
    )
    .orderBy(desc(thread.lastMessageAt))
    .limit(1);
  return found && short(found.id);
}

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
  const made = await compose(c, names, email, seed);
  if (typeof made !== "string")
    await c.db
      .update(outgoing)
      .set({ taskId: c.task.id, written: plainDashes(email.text) })
      .where(eq(outgoing.id, made.id));
  return made;
}
async function compose(c: Context, names: Map<string, string>, email: Email, seed: string) {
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
    if (box.right === "read")
      return `they can only read the mailbox ${box.label}, not answer from it`;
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
  if (!to.length) {
    const found = byName(email.to ?? "", names);
    if (found.length !== 1)
      return found.length
        ? `several people fit "${email.to}": ${found.map((p) => `${p.name} <${p.address}>`).join(", ")}. Ask which one, or use the full address`
        : "there is no full email address. Look it up with list_people";
    to.push(...found);
  }
  // An answer that forgot to say what it answers still belongs in its conversation.
  const answered =
    /^re:/i.test(email.subject ?? "") && (await conversationWith(c, to, email.subject));
  if (answered) return compose(c, names, { ...email, reply_to: answered }, seed);
  if (!email.subject?.trim()) return "it needs a subject";
  // Models like to write "Sam Rivera (sam@x.example)", the way mailboxes are shown to them.
  const wanted = email.from?.trim().toLowerCase();
  const exact = wanted?.match(/[^\s<>()",;]+@[^\s<>()",;]+/)?.[0] ?? wanted;
  const box = exact
    ? c.boxes.find((b) => [b.label.toLowerCase(), b.address.toLowerCase()].includes(exact))
    : c.boxes[0];
  if (!box) return `there is no mailbox ${email.from}`;
  if (box.right === "read") return `they can only read the mailbox ${box.label}, not write from it`;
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
