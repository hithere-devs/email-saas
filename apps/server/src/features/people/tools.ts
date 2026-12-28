import { z } from "zod";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../../agent/tool";
import { fromLocal, localTime } from "../../ai/clock";
import { clip, quote } from "../../ai/prompt";
import { getFeature } from "../settings";
import {
  addNote,
  getPerson,
  listPeople,
  type PersonRow,
  personThreads,
  updatePerson,
} from "./people";

const settingsOf = async (c: Context) => (await getFeature(c.db, c.userId, "people")).settings;

/** Finds who is meant by an address or a name. Two people with one name are never mixed up. */
async function find(c: Context, who: string): Promise<PersonRow> {
  const wanted = who.trim().toLowerCase();
  const address = wanted.match(/[^\s<>,;"'()]+@[^\s<>,;"'()]+/)?.[0];
  const { people } = await listPeople(c.db, c.userId, {
    who: "everyone",
    sort: "recent",
    search: address ?? wanted,
    limit: 8,
    now: c.now,
  });
  const exact = people.filter((p) =>
    address ? p.addresses.includes(address) : p.name.toLowerCase() === wanted,
  );
  const [one, ...more] = exact.length ? exact : people;
  if (!one)
    throw new ToolProblem(`There is no mail with ${who}. Look for another name or address.`);
  if (more.length)
    throw new ToolProblem(
      `Several people fit: ${[one, ...more].map((p) => `${quote(p.name)} <${p.address}>`).join(", ")}. Use the address.`,
    );
  return one;
}
const people = z.string().describe("Their address, or full name");
const asked = (hours: number | null) =>
  hours === null
    ? "unknown"
    : hours < 48
      ? `${Math.max(1, Math.round(hours))} hours`
      : `${Math.round(hours / 24)} days`;

/** What the agent can do with it, while it is on. */
export const peopleTools: Toolbox = {
  read_person: agentTool({
    description:
      "Everything known about one person: how often and when they write, how fast they answer, tags, fields, notes, and the latest conversations with IDs.",
    input: z.object({ person: people }),
    label: ({ person }) => `Looking up ${person}`,
    repeatable: true,
    run: async (c, input) => {
      const settings = await settingsOf(c);
      const row = await find(c, input.person);
      const [page, { threads }] = await Promise.all([
        getPerson(c.db, c.userId, row.address, settings),
        personThreads(c.db, c.userId, row.address),
      ]);
      if (!page) throw new ToolProblem("There is no mail with them.");
      const { numbers: n, keep } = page;
      const when = (date: Date | null) => (date ? localTime(date, c.me.timeZone) : "never");
      return [
        `${quote(page.name)} <${page.addresses.join(">, <")}>${page.organisation ? `, ${quote(page.organisation)}` : ""}`,
        `First contact ${when(n.firstAt)}, last ${when(n.lastAt)} by ${n.lastByYou ? "the user" : "them"}. ${n.received} emails from them, ${n.sent} to them, in ${n.conversations} conversations.`,
        `They usually answer in ${asked(n.theyTakeHours)}, the user in ${asked(n.youTakeHours)}.${n.waitingSince ? ` They wait for an answer since ${when(n.waitingSince)}.` : ""}`,
        n.opens?.tracked &&
          `Of ${n.opens.tracked} tracked emails they opened ${n.opens.opened} and clicked in ${n.opens.clicked}.`,
        page.tags.length && `Tags: ${page.tags.join(", ")}`,
        page.fields.length && page.fields.map((f) => `${f.name}: ${f.value}`).join("\n"),
        keep.weeks &&
          `The user wants to keep in touch every ${keep.weeks} weeks. Next time: ${when(keep.dueAt)}.`,
        page.notes.length &&
          (settings.notesForAi
            ? `The user's private notes. Never quote them in mail:\n${page.notes.map((note) => `- ${when(note.createdAt)}: ${clip(note.text, 800)}`).join("\n")}`
            : `There are ${page.notes.length} notes, which the user keeps out of AI.`),
        `Latest conversations:\n${threads
          .slice(0, 10)
          .map(
            (t) =>
              `<email id="${short(t.id)}" last="${when(t.lastMessageAt)}" subject="${quote(t.subject)}">${quote(clip(t.summary ?? t.snippet, 200))}</email>`,
          )
          .join("\n")}`,
      ]
        .filter(Boolean)
        .join("\n");
    },
  }),

  note_about_person: agentTool({
    description:
      "Write down something about a person on their page, for the user. Only facts the user told you or that stand in their mail.",
    input: z.object({ person: people, note: z.string().min(2).max(2000) }),
    label: ({ person }) => `Writing a note about ${person}`,
    asks: "change",
    run: async (c, { person, note }) => {
      const row = await find(c, person);
      await addNote(c.db, c.userId, row.address, note.trim());
      return `Noted on the page of ${quote(row.name)}.`;
    },
  }),

  tag_people: agentTool({
    description: "Add or remove tags on people, to group them. The user can change it any time.",
    input: z.object({
      people: z.array(people).min(1).max(100),
      add: z.array(z.string().min(1).max(30)).max(10).optional(),
      remove: z.array(z.string()).max(10).optional(),
    }),
    label: ({ people, add = [], remove = [] }) =>
      `${add.length ? `Tagging as ${add.join(", ")}` : `Removing ${remove.join(", ")}`}: ${people.length === 1 ? people[0] : `${people.length} people`}`,
    asks: "change",
    repeatable: true,
    run: async (c, { people, add = [], remove = [] }) => {
      if (!add.length && !remove.length) throw new ToolProblem("Say which tags to add or remove.");
      const gone = remove.map((tag) => tag.toLowerCase());
      const problems: string[] = [];
      let done = 0;
      for (const who of people) {
        c.signal.throwIfAborted();
        try {
          const row = await find(c, who);
          const tags = [...row.tags.filter((tag) => !gone.includes(tag.toLowerCase())), ...add];
          await updatePerson(c.db, c.userId, row.address, { tags });
          done++;
        } catch (error) {
          if (!(error instanceof ToolProblem)) throw error;
          problems.push(error.message);
        }
      }
      return `Changed ${done} of ${people.length}.${problems.length ? ` ${problems.slice(0, 5).join(" ")}` : ""}`;
    },
  }),

  list_people_by: agentTool({
    description:
      "List people by tag, by organisation (what stands behind the @), or by when they last had contact. With their address, last contact and numbers. Use it for questions like who has been quiet since summer.",
    input: z.object({
      tag: z.string().optional(),
      organisation: z.string().optional(),
      quiet_since: z.string().optional().describe("YYYY-MM-DD: no contact since that day"),
      contact_after: z.string().optional().describe("YYYY-MM-DD: contact on or after that day"),
      due: z.boolean().optional().describe("Only those it is time to write to"),
      sort: z.enum(["recent", "most", "name", "waiting"]).optional(),
      page: z.number().int().min(1).optional(),
    }),
    label: ({ tag, organisation }) =>
      `Looking through people${tag ? ` tagged ${tag}` : ""}${organisation ? ` at ${organisation}` : ""}`,
    repeatable: true,
    run: async (c, input) => {
      const day = (text?: string) => {
        if (!text) return undefined;
        const at = fromLocal(`${text.slice(0, 10)}T00:00`, c.me.timeZone);
        if (!at) throw new ToolProblem("Give days as YYYY-MM-DD.");
        return at;
      };
      const size = 60;
      const settings = await settingsOf(c);
      const { people, total, next } = await listPeople(c.db, c.userId, {
        who: settings.who === "written" ? "written" : "people",
        sort: input.sort ?? "recent",
        tag: input.tag,
        organisation: input.organisation?.replace(/^@/, ""),
        due: input.due,
        before: day(input.quiet_since),
        after: day(input.contact_after),
        mailboxId: c.task.mailboxId ?? undefined,
        offset: ((input.page ?? 1) - 1) * size,
        limit: size,
        now: c.now,
      });
      const lines = people.map(
        (p) =>
          `${quote(p.name)} <${p.address}>, last contact ${localTime(p.lastAt, c.me.timeZone).slice(0, 10)}, ${p.received} from them, ${p.sent} to them${p.tags.length ? `, tags: ${p.tags.join(", ")}` : ""}`,
      );
      return `${total} people.\n${lines.join("\n") || "Nobody fits."}${next ? `\nThere are more. Ask for page ${(input.page ?? 1) + 1}.` : ""}`;
    },
  }),
};
