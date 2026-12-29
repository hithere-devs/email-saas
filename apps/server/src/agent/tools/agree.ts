import { eq } from "drizzle-orm";
import { z } from "zod";
import { agentCall, agentTask, type Grant } from "../../db/schema";
import { listContacts } from "../../mail/contacts";
import { wroteTo } from "../outside";
import { agentTool, type Context, type Toolbox, ToolProblem } from "../tool";
import { openTable } from "./lists";

/** What the person saw and said yes to. Kept with the call, so nothing else can be meant by it. */
export type Agreed = {
  summary: string;
  steps: string[];
  send: number;
  people: { address: string; name: string; known: boolean }[];
  trash: number;
};
const MOST = 1000;
const find = (text: string) =>
  text.match(/[^\s<>,;"'()]+@[^\s<>,;"'()]+\.[^\s<>,;"'().]+/)?.[0]?.toLowerCase();

const input = z.object({
  summary: z.string().min(5).max(300).describe("What they will have in the end, in one sentence"),
  steps: z.array(z.string().max(200)).min(1).max(10),
  send_to: z.array(z.string()).max(MOST).optional().describe("Every address that gets an email"),
  list: z.string().optional().describe("Or a saved list with a column of addresses"),
  emails: z.number().int().min(0).max(MOST).optional().describe("How many emails in all"),
  trash: z.number().int().min(0).max(2000).optional().describe("How many conversations to trash"),
});

async function planned(c: Context, given: z.infer<typeof input>): Promise<Agreed> {
  const { summary, steps, send_to = [], list, emails, trash = 0 } = given;
  const rows = list ? (await openTable(c, list)).rows : [];
  const found = [
    ...send_to.map((text) => find(text)),
    ...rows.map((row) => {
      for (const [key, value] of Object.entries(row))
        if (!key.startsWith("_") && !["sources", "text", "body"].includes(key)) {
          const address = value.length < 200 && find(value);
          if (address) return address;
        }
      return undefined;
    }),
  ].flatMap((address) => address ?? []);
  const addresses = [...new Set(found)].slice(0, MOST);
  const [known, contacts] = await Promise.all([
    wroteTo(c, addresses),
    listContacts(c.db, c.userId),
  ]);
  const names = new Map(contacts.map((p) => [p.address.toLowerCase(), p.name]));
  const send = Math.min(emails ?? addresses.length, MOST);
  if (send && !addresses.length)
    throw new ToolProblem("Say who the emails go to, with send_to or a list.");
  if (!send && !trash)
    throw new ToolProblem(
      "This plan sends nothing and throws nothing away, so it needs no yes. Just go on.",
    );
  return {
    summary,
    steps,
    send,
    people: addresses.map((address) => ({
      address,
      name: names.get(address) ?? "",
      known: known.has(address),
    })),
    trash,
  };
}

export const agreeTools: Toolbox = {
  agree_plan: agentTool({
    description:
      "For work that sends several emails or throws mail away: show the whole plan once and get one yes for all of it. After that, sending to exactly these people and trashing within these numbers goes on without asking again. Use it when you know who gets the emails, before you send the first. Not needed for a single email.",
    input,
    label: ({ summary }) => summary,
    asks: "always",
    preview: planned,
    repeatable: true,
    run: async (c, _, call) => {
      const [saved] = await c.db
        .select({ preview: agentCall.preview })
        .from(agentCall)
        .where(eq(agentCall.id, call.id));
      if (!saved) throw new ToolProblem("That plan is gone. Show it again.");
      const { send, people, trash } = saved.preview as Agreed;
      const grant: Grant = { send, to: people.map((p) => p.address), trash };
      c.task.grant = grant;
      await c.db.update(agentTask).set({ grant }).where(eq(agentTask.id, c.task.id));
      return `They agreed. Without asking again you may send ${send} emails to ${people.length} people${trash ? ` and throw away ${trash} conversations` : ""}. Anything beyond that asks them again.`;
    },
  }),
};

/** What someone made smaller before they said yes. Nothing can be made larger here. */
export function cutDown(
  agreed: Agreed,
  { send, trash, without = [] }: { send?: number; trash?: number; without?: string[] },
): Agreed {
  const out = new Set(without.map((a) => a.toLowerCase()));
  const people = agreed.people.filter((p) => !out.has(p.address));
  const most = people.length ? agreed.send : 0;
  return {
    ...agreed,
    people,
    send: Math.max(0, Math.min(most, send ?? most)),
    trash: Math.max(0, Math.min(agreed.trash, trash ?? agreed.trash)),
  };
}

/** Takes what was used off what is left, in the database, so two servers never both spend it. */
export async function spendGrant(c: Context, used: { send?: number; trash?: number }) {
  const { grant } = c.task;
  if (!grant) return;
  const next = {
    ...grant,
    send: Math.max(0, grant.send - (used.send ?? 0)),
    trash: Math.max(0, grant.trash - (used.trash ?? 0)),
  };
  c.task.grant = next;
  await c.db.update(agentTask).set({ grant: next }).where(eq(agentTask.id, c.task.id));
}
