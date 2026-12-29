import { and, eq, inArray, sql } from "drizzle-orm";
import { agentEvent, agentTask, message, thread } from "../db/schema";
import { may } from "../mail/access";
import { listFiles, readFile } from "../mail/files";
import type { Context } from "./tool";

/*
 * Three things together are dangerous: text by strangers, private mail, and a way out. The agent
 * always has the second. So as soon as it has read something a stranger wrote, nothing leaves
 * without the person, whatever they chose about asking. This is decided here and not by the model.
 */

const clean = (address: string) => address.trim().toLowerCase();

/** What the person said in this task, with the text of their files. */
export async function saidByPerson(c: Context) {
  const events = await c.db
    .select({ text: agentEvent.text, fileIds: agentEvent.fileIds })
    .from(agentEvent)
    .where(and(eq(agentEvent.taskId, c.task.id), eq(agentEvent.kind, "person")));
  const files = await listFiles(
    c.db,
    c.userId,
    events.flatMap((e) => e.fileIds),
  );
  const contents = await Promise.all(files.map((f) => readFile(c.db, c.userId, f.id)));
  return [...events.map((e) => e.text), ...contents.map((f) => f?.data.toString("utf8") ?? "")]
    .join("\n")
    .toLowerCase();
}

/** Addresses the person named themselves in this task, and their own. */
export async function named(c: Context, addresses: string[]) {
  const said = await saidByPerson(c);
  const own = new Set(c.boxes.map((box) => clean(box.address)));
  return new Set(addresses.map(clean).filter((a) => own.has(a) || said.includes(a)));
}

/** Of these, the ones the person has written to before. Getting mail from someone proves nothing. */
export async function wroteTo({ db, userId, boxes }: Context, addresses: string[]) {
  const wanted = [...new Set(addresses.map(clean))];
  if (!wanted.length) return new Set<string>();
  const person = sql<string>`lower(p.value ->> 'address')`;
  const rows = await db
    .selectDistinct({ address: person })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(
      sql`lateral jsonb_array_elements(${message.to} || ${message.cc}) p(value)`,
      sql`true`,
    )
    .where(
      and(
        may(userId, "read", thread.mailboxId),
        eq(message.outgoing, true),
        eq(message.away, false),
        inArray(person, wanted),
      ),
    );
  return new Set([...rows.map((r) => r.address), ...boxes.map((box) => clean(box.address))]);
}

/** From now on nothing leaves this task without a yes. */
export async function markOutside(c: Context) {
  if (c.task.outside) return;
  c.task.outside = true;
  await c.db.update(agentTask).set({ outside: true }).where(eq(agentTask.id, c.task.id));
}
/** Notes whether mail that was just read includes something by a stranger. */
export async function heardFrom(c: Context, addresses: string[]) {
  if (c.task.outside || !addresses.length) return;
  const known = await wroteTo(c, addresses);
  if (addresses.some((a) => !known.has(clean(a)))) await markOutside(c);
}

const links = (text: string) =>
  (text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []).map((l) => l.replace(/[.,;:]+$/, ""));
/**
 * Web addresses that nobody gave: not the person, no page and no mail. A model that was tricked could
 * hide private things in one, because opening it tells them to whoever runs that site.
 */
export async function madeUpLinks(c: Context, text: string) {
  if (!c.task.outside) return [];
  const suspicious = links(text).filter((link) => {
    if (!URL.canParse(link)) return true;
    const { search, pathname, hostname, hash } = new URL(link);
    return search || hash || pathname.length > 40 || hostname.split(".").length > 4;
  });
  if (!suspicious.length) return [];
  const seen = `${await saidByPerson(c)} ${JSON.stringify(c.task.messages.filter((m) => m.role === "tool")).toLowerCase()}`;
  return suspicious.filter((link) => !seen.includes(link.toLowerCase()));
}
