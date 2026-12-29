import { plural } from "./format";
import type { Call, Person, Repeat, Task, TaskEvent, TaskRow } from "./trpc";

export type Email = {
  id: string;
  to: Person[];
  cc: Person[];
  subject: string;
  text: string;
  sendAt: Date | null;
};
export type Filed = { id: string; subject: string; from: string };

/** What a waiting call asks for, in a shape the page can trust. */
export type Approval =
  | {
      kind: "send";
      emails: Email[];
      twice: string[];
      never: string[];
      strangers: string[];
      /** What a second reader found, by email. */
      checked: { id: string; unread: boolean; findings: { quote: string; why: string }[] }[];
    }
  | {
      kind: "agree";
      summary: string;
      steps: string[];
      send: number;
      people: { address: string; name: string; known: boolean }[];
      trash: number;
    }
  | { kind: "go_on"; used: string }
  | { kind: "when"; task: string; from: string; words: string; condition: string }
  | { kind: "mail"; trash: boolean; mail: Filed[] }
  | {
      kind: "rule";
      rule: { text: string; fromAddress: string | null; actionLabel: string };
      matches: { id: string; subject: string; people: Person[]; lastMessageAt: Date }[];
    }
  | {
      kind: "tool";
      name: string;
      description: string;
      inputs: [string, string][];
      code: string;
      hosts: string[];
      tried: { result?: string; problem?: string } | null;
    }
  | { kind: "connect"; name: string; url: string; why: string }
  | { kind: "skill"; name: string; when: string; instructions: string }
  | { kind: "remember"; fact: string }
  | { kind: "plan"; task: string; start: string; repeat: Repeat | null }
  | { kind: "event"; title: string; text: string; guests: string[]; note: string }
  | { kind: "question"; question: string; options: string[] }
  | { kind: "other"; service: string | null; tool: string; input: unknown };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const texts = (value: unknown) => list(value).map(text).filter(Boolean);
const people = (value: unknown): Person[] =>
  list(value).flatMap((p) => {
    const { name, address } = record(p);
    return address ? [{ name: text(name), address: text(address) }] : [];
  });
const time = (value: unknown) => {
  const at = new Date(text(value));
  return Number.isNaN(at.getTime()) ? null : at;
};
const pairs = (value: unknown) =>
  Object.entries(record(value)).map(([k, v]): [string, string] => [k, text(v) || String(v)]);

/**
 * Previews are saved as plain data, some of it written by a model. Nothing here assumes that a
 * field is there, because this is where someone decides, and a broken page would hide that.
 */
export function approvalOf(call: Pick<Call, "tool" | "preview">): Approval {
  const p = record(call.preview);
  switch (call.tool) {
    case "send_drafts":
      return {
        kind: "send",
        emails: list(p.emails).map((e) => {
          const email = record(e);
          return {
            id: text(email.id),
            to: people(email.to),
            cc: people(email.cc),
            subject: text(email.subject),
            text: text(email.text),
            sendAt: time(email.sendAt),
          };
        }),
        twice: texts(p.twice),
        never: texts(p.never),
        strangers: texts(p.strangers).map((a) => a.toLowerCase()),
        checked: list(p.checked).map((c) => {
          const { id, unread, findings } = record(c);
          return {
            id: text(id),
            unread: unread === true,
            findings: list(findings).map((f) => {
              const { quote, why } = record(f);
              return { quote: text(quote), why: text(why) };
            }),
          };
        }),
      };
    case "agree_plan":
      return {
        kind: "agree",
        summary: text(p.summary),
        steps: texts(p.steps),
        send: Number(p.send) || 0,
        people: list(p.people).flatMap((person) => {
          const { address, name, known } = record(person);
          return address
            ? [{ address: text(address), name: text(name), known: known === true }]
            : [];
        }),
        trash: Number(p.trash) || 0,
      };
    case "go_on":
      return { kind: "go_on", used: text(p.used) };
    case "start_when":
      return {
        kind: "when",
        task: text(p.task),
        from: text(p.from),
        words: text(p.words),
        condition: text(p.condition),
      };
    case "trash_mail":
    case "file_mail":
      return {
        kind: "mail",
        trash: call.tool === "trash_mail",
        mail: list(p.mail).map((m) => {
          const { id, subject, from } = record(m);
          return { id: text(id), subject: text(subject), from: text(from) };
        }),
      };
    case "make_rule": {
      const rule = record(p.rule);
      return {
        kind: "rule",
        rule: {
          text: text(rule.text),
          fromAddress: text(rule.fromAddress) || null,
          actionLabel: text(rule.actionLabel),
        },
        matches: list(p.matches).flatMap((m) => {
          const match = record(m);
          const lastMessageAt = time(match.lastMessageAt);
          return lastMessageAt
            ? [
                {
                  id: text(match.id),
                  subject: text(match.subject),
                  people: people(match.people),
                  lastMessageAt,
                },
              ]
            : [];
        }),
      };
    }
    case "make_tool": {
      const tried = p.tried ? record(p.tried) : null;
      return {
        kind: "tool",
        name: text(p.name).replaceAll("_", " "),
        description: text(p.description),
        inputs: pairs(p.inputs),
        code: text(p.code),
        hosts: texts(p.hosts),
        tried: tried && {
          result: text(tried.result) || undefined,
          problem: text(tried.problem) || undefined,
        },
      };
    }
    case "connect_service":
      return { kind: "connect", name: text(p.name), url: text(p.url), why: text(p.why) };
    case "save_skill":
      return {
        kind: "skill",
        name: text(p.name),
        when: text(p.when_to_use),
        instructions: text(p.instructions),
      };
    case "remember":
      return { kind: "remember", fact: text(p.fact) };
    case "plan_task":
      return {
        kind: "plan",
        task: text(p.task),
        start: text(p.start),
        repeat: (text(p.repeat) || null) as Repeat | null,
      };
    case "create_event":
    case "change_event":
    case "delete_event":
    case "answer_invitation":
      return {
        kind: "event",
        title: text(p.title),
        text: text(p.text),
        guests: texts(p.guests),
        note: text(p.note),
      };
    case "ask_person":
      return { kind: "question", question: text(p.question), options: texts(p.options) };
    default:
      return {
        kind: "other",
        service: text(p.service) || null,
        tool: (text(p.tool) || call.tool).replaceAll("_", " "),
        input: "input" in p ? p.input : call.preview,
      };
  }
}

export type Block =
  | { kind: "person" | "agent" | "note"; id: number; event: TaskEvent }
  /** Things it did by itself, next to each other. */
  | { kind: "work"; id: number; calls: Call[] }
  /** Something the person has decided. */
  | { kind: "decided"; id: number; call: Call }
  | { kind: "asking"; id: number; call: Call };

/** Puts quiet work together, so sixty small steps do not bury one answer. */
export function blocksOf(events: TaskEvent[]) {
  const blocks: Block[] = [];
  for (const event of events) {
    if (event.kind !== "call") {
      blocks.push({ kind: event.kind, id: event.id, event });
      continue;
    }
    const { call } = event;
    // The plan is on the page itself.
    if (!call || call.tool === "plan" || call.tool === "get_tools") continue;
    if (call.state === "waiting") blocks.push({ kind: "asking", id: event.id, call });
    else if (call.preview || call.tool === "ask_person")
      blocks.push({ kind: "decided", id: event.id, call });
    else {
      const last = blocks.at(-1);
      if (last?.kind === "work") last.calls.push(call);
      else blocks.push({ kind: "work", id: event.id, calls: [call] });
    }
  }
  return blocks;
}

const numberIn = (label: string) => Number(/\b(\d+)\b/.exec(label)?.[1] ?? 1);
/** Something it said on the way, with more work after it. The answer is what it says last. */
export function isRemark(blocks: Block[], at: number): boolean {
  if (blocks[at]?.kind !== "agent") return false;
  const next = blocks[at + 1]?.kind;
  return next === "work" || (next === "agent" && isRemark(blocks, at + 1));
}

const counted = (calls: Call[], one: string) =>
  plural(
    calls.reduce((sum, call) => sum + numberIn(call.label), 0),
    one,
  );
const times = (n: number) => (n === 1 ? "" : n === 2 ? " twice" : ` ${n} times`);
const did: Record<string, (calls: Call[]) => string> = {
  search_mail: (c) => `searched mail${times(c.length)}`,
  list_mail: () => "looked through your lists",
  read_mail: (c) => `read ${counted(c, "conversation")}`,
  file_mail: (c) => `filed ${counted(c, "conversation")}`,
  list_people: () => "looked up people",
  read_file: (c) => `read ${plural(c.length, "file")}`,
  read_attachment: (c) => `read ${plural(c.length, "file")} from your mail`,
  sheet_to_list: () => "made a list from a spreadsheet",
  search_files: (c) => `searched files${times(c.length)}`,
  save_list_as_file: (c) => `saved ${plural(c.length, "file")}`,
  attach_file: () => "attached files",
  save_list: () => "made a list",
  read_list: () => "read its list",
  for_each: () => "worked through a list",
  research: (c) => `looked up ${plural(c.length, "thing")} on the web`,
  write_drafts: (c) => `wrote ${counted(c, "draft")}`,
  drafts_from_list: () => "made drafts from a list",
  open_skill: () => "opened a skill",
  send_drafts: (c) => `sent ${counted(c, "email")}`,
  trash_mail: (c) => `moved ${counted(c, "conversation")} to trash`,
  make_rule: (c) => `made ${plural(c.length, "rule")}`,
  remember: () => "remembered something",
  plan_task: () => "planned something for later",
  start_when: () => "set up something for certain mail",
  decide_sender: () => "decided who gets in",
  leave_newsletters: () => "looked through newsletters",
  check_sent: () => "checked sent mail",
  change_drafts: (c) => `corrected ${counted(c, "draft")}`,
  list_promises: () => "looked through promises",
  list_new_senders: () => "looked at new senders",
};

/** The second reader found something, so nothing left yet. That is no failure. */
export const wasSentBack = (call: Pick<Call, "tool" | "state" | "output">) =>
  call.tool === "send_drafts" &&
  call.state === "failed" &&
  Boolean(call.output?.startsWith("Nothing was sent yet."));

/** "Searched mail 3 times, read 5 conversations and wrote 2 drafts" */
export function workSummary(given: Call[]) {
  // What did not work is counted beside it, and not as if it had happened.
  const worked = given.filter((call) => call.state === "done");
  const calls = worked.length ? worked : given;
  const byTool = new Map<string, Call[]>();
  for (const call of calls) {
    const outside = call.tool.includes("__") ? call.tool.split("__", 1)[0] : null;
    const key = outside ?? (call.tool.startsWith("my_") ? "my_" : call.tool);
    byTool.set(key, [...(byTool.get(key) ?? []), call]);
  }
  const parts = [...byTool].map(([tool, own]) => {
    const say = did[tool];
    if (say) return say(own);
    return tool === "my_"
      ? `used its own tools${times(own.length)}`
      : `used ${tool.replaceAll("_", " ")}${times(own.length)}`;
  });
  const last = parts.pop() ?? "";
  const all = parts.length ? `${parts.join(", ")} and ${last}` : last;
  return all.charAt(0).toUpperCase() + all.slice(1);
}

export type Piece =
  | { at: number; text: string; look?: "bold" | "code" }
  | { at: number; url: string }
  | { at: number; ref: string }
  /** A file it made, to download. */
  | { at: number; file: string };
const inline =
  /\[mail:([\w-]{8})\]|\*\*([^*\n]+)\*\*|`([^`\n]+)`|(https?:\/\/[^\s<>()[\]"']+[^\s<>()[\]"'.,;:!?])|\[file:([\w-]{8,36})\]/g;

/** Splits one line of an answer into plain words, links and references to mail. */
export function piecesOf(line: string) {
  const pieces: Piece[] = [];
  let at = 0;
  for (const match of line.matchAll(inline)) {
    const [all, ref, bold, code, url, file] = match;
    let before = line.slice(at, match.index);
    // A reference belongs to the word before it.
    if (ref) before = before.trimEnd();
    if (before) pieces.push({ at, text: before });
    if (ref) pieces.push({ at: match.index, ref });
    else if (bold) pieces.push({ at: match.index, text: bold, look: "bold" });
    else if (code) pieces.push({ at: match.index, text: code, look: "code" });
    else if (url) pieces.push({ at: match.index, url });
    else if (file) pieces.push({ at: match.index, file });
    at = match.index + all.length;
  }
  if (at < line.length) pieces.push({ at, text: line.slice(at) });
  return pieces;
}

export type Paragraph = { at: number; kind: "text" | "bullets" | "numbers"; lines: string[] };

/** Agents are told to write plain sentences. Some still make lists, so those stay readable. */
export function paragraphsOf(answer: string) {
  // Models also point at drafts and lists this way. Those have their own buttons below the answer.
  answer = answer.replace(/[ \t]*\[(?!mail:|file:)[a-z]+:[\da-f-]{8,36}\]/g, "");
  const paragraphs: Paragraph[] = [];
  let at = 0;
  let open = false;
  for (const raw of answer.split("\n")) {
    const line = raw.trim();
    const item = /^(?:([-*\u2022])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    const kind = item ? (item[1] ? "bullets" : "numbers") : "text";
    const words = item ? (item[3] ?? "") : line.replace(/^#{1,4}\s+/, "");
    const last = paragraphs.at(-1);
    if (!line) open = false;
    else if (last && last.kind === kind && (open || kind !== "text")) last.lines.push(words);
    else paragraphs.push({ at, kind, lines: [words] });
    if (line) open = true;
    at += raw.length + 1;
  }
  return paragraphs;
}

export const isActive = (status: TaskRow["status"]) => status === "ready" || status === "working";

export const repeats: Record<Repeat, string> = {
  day: "every day",
  weekday: "every weekday",
  week: "every week",
  month: "every month",
};

/** The first and last moment a set of emails leaves, when they are spread out. */
export function span(emails: Pick<Email, "sendAt">[]) {
  const sorted = emails
    .flatMap((e) => (e.sendAt ? [e.sendAt] : []))
    .sort((a, b) => a.getTime() - b.getTime());
  const [first] = sorted;
  const last = sorted.at(-1);
  return first && last ? { first, last } : null;
}

type Addressed = { to: Person[]; cc: Person[]; bcc?: Person[] };
export const unknownIn = ({ to, cc, bcc = [] }: Addressed, strangers: string[]) =>
  [...to, ...cc, ...bcc].filter((p) => strangers.includes(p.address.toLowerCase()));

/**
 * What typed words mean while a yes is wanted. Only a plain yes counts as one. Anything else is a
 * wish for something different, so nothing happens on a sentence that was read wrong.
 */
export function readAnswer(words: string): { yes: boolean; note?: string } {
  const plain = words
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "");
  if (/^(y|yes|yes please|ok|okay|sure|go ahead|do it|send it|send them)$/.test(plain))
    return { yes: true };
  if (/^(n|no|no thanks|don't|dont|stop)$/.test(plain)) return { yes: false };
  return { yes: false, note: words.trim() };
}

/** What became of something that was not allowed, in a word before its name. */
export const refusedWords = (output: string | null) =>
  output?.startsWith("The person stopped")
    ? "Stopped: "
    : output?.startsWith("Not approved")
      ? "Not done: "
      : "You said no: ";

/** What the person wrote with their no. The rest of the text is for the model. */
export const noteOf = (output: string | null) =>
  /They wrote: ([\s\S]+?)(?: Do not try the same again\.)?$/.exec(output ?? "")?.[1] ?? null;

/** Columns are named for a program, like company_name. */
export const columnLabel = (name: string) => {
  const words = name.replaceAll("_", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Tools that change what the mail screens show. */
const touches = new Set([
  "make_rule",
  "file_mail",
  "trash_mail",
  "write_drafts",
  "drafts_from_list",
  "send_drafts",
  "attach_file",
]);
export const changesMade = (task: Task) =>
  task.events.filter((e) => e.call?.state === "done" && touches.has(e.call.tool)).length;

type Row = Record<string, unknown>;
/** Rows of a list as shown: everything is text, and nothing is ever "[object Object]". */
export const cellText = (value: unknown) =>
  value === null || value === undefined
    ? ""
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);

/** The list as a file for a spreadsheet. Text that would run as a formula there stays text. */
export function toCsv(columns: string[], rows: Row[]) {
  const field = (value: unknown) => {
    const words = cellText(value);
    const safe = /^[=+\-@\t\r]/.test(words) && Number.isNaN(Number(words)) ? `'${words}` : words;
    return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return [columns, ...rows.map((row) => columns.map((column) => row[column]))]
    .map((fields) => fields.map(field).join(","))
    .join("\r\n");
}
