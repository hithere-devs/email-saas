import { z } from "zod";
import { agentTool, type Toolbox } from "./tool";

/*
 * A model picks better from a few tools than from fifty, and every tool costs room in each step.
 * So it always has the basic ones, sees one line about each other set, and opens what it needs.
 */

export type Group = {
  id: string;
  /** One line for the model: what these are for. */
  about: string;
  tools: Toolbox;
  /** Words of the person that make it likely, so it is open from the start. */
  when?: RegExp;
};

const basic = [
  "plan",
  "agree_plan",
  "ask_person",
  "search_mail",
  "list_mail",
  "read_mail",
  "file_mail",
  "write_drafts",
  "change_drafts",
  "send_drafts",
];

const own: (Omit<Group, "tools"> & { names: string[] })[] = [
  {
    id: "lists",
    about:
      "files and spreadsheets the person added, and work on many items: save lists, do the same for each row, make a draft per row",
    names: ["read_file", "save_list", "read_list", "for_each", "drafts_from_list"],
    when: /\b(list|csv|spreadsheet|excel|rows?|everyone|each|all of them|\d{2,} (people|emails|companies|leads|contacts))\b/i,
  },
  {
    id: "web",
    about: "find something out on the web, or read a web page",
    names: ["research"],
    when: /https?:|\b(web|online|google|look up|research|website|find out|news about)\b/i,
  },
  {
    id: "tidy",
    about:
      "throw mail away, standing rules for new mail, block a sender, let new senders in, leave newsletters, look up people and what became of sent mail",
    names: [
      "trash_mail",
      "make_rule",
      "decide_sender",
      "leave_newsletters",
      "list_people",
      "check_sent",
    ],
    when: /\b(delete|trash|throw|rule|always|from now on|block|unsubscribe|newsletters?|spam|opened|bounced|clean)\b/i,
  },
  {
    id: "later",
    about: "do something at a certain time, again and again, or each time a certain email arrives",
    names: ["plan_task", "start_when"],
    when: /\b(every|each time|whenever|when(ever)? .{0,40}(arrives?|comes?|gets?|writes?|emails?|sends?)|tomorrow|tonight|next (week|month)|later|on (mon|tues|wednes|thurs|fri|satur|sun)day|at \d)\b/i,
  },
  {
    id: "learn",
    about: "remember a wish for good, save a way of working, write a new tool, connect a service",
    names: ["remember", "save_skill", "make_tool", "connect_service"],
    when: /\b(remember|don'?t forget|skill|next time|connect|tool|mcp|calculate)\b/i,
  },
];

/** What the model is told about each feature that is on. */
const features: Record<string, { about: string; when?: RegExp }> = {
  followups: {
    about: "write again by itself when nobody answers",
    when: /\b(follow.?ups?|remind them|nudge|no answer|don'?t reply|chase)\b/i,
  },
  calendar: {
    about: "their calendar: events, free times, invitations, booking and moving meetings",
    when: /\b(calendar|meeting|appointment|schedule|free|busy|invite|invitation|event|book|call with)\b/i,
  },
  people: {
    about: "what they noted about people, and everything known about one person",
    when: /\b(who is|notes? (on|about)|about (him|her|them)|contact)\b/i,
  },
  health: { about: "whether their mail arrives, and people never to write to" },
  documents: {
    about: "read files inside their mail, such as PDF, Excel and Word, and add files to drafts",
    when: /\b(pdf|attachments?|attached|file|invoice|contract|document|receipt|word|excel|slides)\b/i,
  },
  phone: { about: "send a notification to their phone", when: /\b(phone|notify|notification)\b/i },
  services: { about: "how their other mailboxes are connected" },
  team: {
    about: "shared mailboxes: who has which conversation, and notes between colleagues",
    when: /\b(assign|colleagues?|team|shared|hand (it|this|them) to)\b/i,
  },
  promises: {
    about: "what they promised others and what others promised them",
    when: /\b(promis|owe|said (i|they|he|she)|commit)/i,
  },
  screener: {
    about: "people who wrote for the first time and wait to be let in",
    when: /\b(new senders?|first time|screener|let in)\b/i,
  },
};

type Sources = {
  builtIn: Toolbox;
  /** By the name of the feature. */
  features: Record<string, Toolbox>;
  made: Toolbox;
  services: Toolbox;
  /** They saved ways of working, so the tool to open them has to be there. */
  hasSkills: boolean;
};

const pick = (box: Toolbox, names: string[]) =>
  Object.fromEntries(names.flatMap((name) => (box[name] ? [[name, box[name]]] : []))) as Toolbox;

export function groupsOf({ builtIn, features: extra, made, services }: Sources): Group[] {
  const byService = new Map<string, Toolbox>();
  for (const [name, tool] of Object.entries(services)) {
    const [service = name] = name.split("__");
    byService.set(service, { ...byService.get(service), [name]: tool });
  }
  return [
    ...own.map(({ names, ...set }) => ({ ...set, tools: pick(builtIn, names) })),
    ...Object.entries(extra).map(([id, tools]) => ({
      id,
      about: features[id]?.about ?? id,
      when: features[id]?.when,
      tools,
    })),
    ...(Object.keys(made).length
      ? [
          {
            id: "own",
            about: `written for this person: ${Object.keys(made).join(", ")}`,
            tools: made,
          },
        ]
      : []),
    ...[...byService].map(([id, tools]) => ({
      id: `service_${id}`,
      about: `the connected service ${id}: ${Object.keys(tools)
        .map((name) => name.split("__")[1] ?? name)
        .slice(0, 12)
        .join(", ")}`,
      when: new RegExp(`\\b${id.replace(/[^a-z0-9]+/gi, ".?")}\\b`, "i"),
      tools,
    })),
  ].filter((group) => Object.keys(group.tools).length > 0);
}

/** The tools for this step: the basic ones, the opened sets, and a way to open more. */
export function offer(sources: Sources, opened: string[], said: string) {
  const groups = groupsOf(sources);
  const isOpen = (g: Group) => opened.includes(g.id) || Boolean(g.when?.test(said));
  const open = groups.filter(isOpen);
  const closed = groups.filter((g) => !isOpen(g));
  const all: Toolbox = Object.assign({}, sources.builtIn, ...groups.map((g) => g.tools)) as Toolbox;
  const offered: Toolbox = Object.assign(
    pick(sources.builtIn, [...basic, ...(sources.hasSkills ? ["open_skill"] : [])]),
    ...open.map((g) => g.tools),
  );
  if (closed.length) {
    const get = agentTool({
      description: `Open more tools when the ones you have are not enough. They are there from the next step on. Sets:\n${closed.map((g) => `${g.id}: ${g.about}`).join("\n")}`,
      input: z.object({ sets: z.array(z.string()).min(1).max(6) }),
      label: ({ sets }) => `Getting tools for ${sets.join(", ").replaceAll("_", " ")}`,
      repeatable: true,
      run: async (_, { sets }) => {
        const found = groups.filter((g) => sets.includes(g.id));
        return found.length
          ? `Open now: ${found.flatMap((g) => Object.keys(g.tools)).join(", ")}.`
          : `There is no such set. There are: ${groups.map((g) => g.id).join(", ")}.`;
      },
    });
    offered.get_tools = get;
    all.get_tools = get;
  }
  return { offered, all, groupOf: (tool: string) => groups.find((g) => g.tools[tool])?.id };
}
