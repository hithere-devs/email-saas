import { eq } from "drizzle-orm";
import { z } from "zod";
import { columnName, toTable } from "../../agent/csv";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../../agent/tool";
import { listTools, openTable, saveTable, visible } from "../../agent/tools/lists";
import { findMailFile } from "../../agent/tools/mail";
import { localTime } from "../../ai/clock";
import { clip, quote } from "../../ai/prompt";
import { agentEvent } from "../../db/schema";
import { listFiles, saveFile } from "../../mail/files";
import { getFeature } from "../settings";
import { type Document, openDocument, outline, partsOf, type Source } from "./documents";
import { kindOf } from "./kinds";
import { searchFiles } from "./search";
import { asRows, makeCsv, makeExcel } from "./write";

const LENGTH = 12_000;

async function settingsOf(c: Context) {
  const { on, settings } = await getFeature(c.db, c.userId, "documents");
  return on && settings.forAgent ? settings : null;
}
async function need(c: Context) {
  const settings = await settingsOf(c);
  if (!settings) throw new ToolProblem("The person has turned off reading files for you.");
  return settings;
}

/** Files the person gave with their messages in this task. */
async function givenFile(c: Context, ref: string) {
  const events = await c.db
    .select({ fileIds: agentEvent.fileIds })
    .from(agentEvent)
    .where(eq(agentEvent.taskId, c.task.id));
  const id = events.flatMap((e) => e.fileIds).find((f) => ref.length >= 8 && f.startsWith(ref));
  return id ? ((await listFiles(c.db, c.userId, [id]))[0] ?? null) : null;
}

/** A file in their mail or one they gave, whichever has this ID. */
async function open(c: Context, ref: string) {
  const settings = await need(c);
  const id = ref.replace(/[^\w-]/g, "");
  const given = await givenFile(c, id);
  const inMail = given || id.length < 8 ? null : await findMailFile(c, id);
  const source: Source | null = given
    ? { fileId: given.id }
    : inMail
      ? { attachmentId: inMail }
      : null;
  if (!source) throw new ToolProblem("There is no file with that ID.");
  const found = await openDocument(c.db, c.userId, source, settings);
  if (found?.state !== "ready")
    throw new ToolProblem(found?.problem ?? "This file could not be read.");
  return found;
}

/** What the file consists of, so the model knows what it can ask for. */
async function shape(c: Context, found: Document) {
  const parts = await outline(c.db, found.id);
  const sheets = new Map<string, { rows: number; columns: number }>();
  for (const p of parts)
    if (p.first !== null) {
      const sheet = sheets.get(p.name) ?? { rows: 0, columns: 0 };
      sheets.set(p.name, {
        rows: sheet.rows + p.rows,
        columns: Math.max(sheet.columns, p.columns),
      });
    }
  return { parts, sheets };
}
const extras = (found: Document) =>
  [found.note, found.cut && "The file is larger than the limits, so its end is missing."]
    .filter(Boolean)
    .join(" ");

/** Words by other people, marked as such. */
const asPage = (name: string, text: string) =>
  `<page file="${quote(name)}">\n${text.replaceAll(/<(\/?)page/gi, "&lt;$1page")}\n</page>`;

async function readPart(
  c: Context,
  found: Document,
  { sheet, page, from = 0 }: { sheet?: string; page?: number; from?: number },
) {
  const { sheets, parts } = await shape(c, found);
  const head = extras(found);
  if (sheets.size) {
    const names = [...sheets.keys()];
    const name =
      names.find((n) => n.toLowerCase() === sheet?.toLowerCase()) ?? (sheet ? null : names[0]);
    if (name === null || name === undefined)
      throw new ToolProblem(`There is no sheet ${sheet}. There are: ${names.join(", ")}.`);
    const first = Math.max(1, from);
    const rows = (await partsOf(c.db, found.id))
      .filter((p) => p.name === name)
      .flatMap((p) => (p.rows ?? []).map((row, i) => ({ number: (p.first ?? 1) + i, row })));
    let text = "";
    let last = first - 1;
    for (const { number, row } of rows) {
      if (number < first) continue;
      const line = `${number}. ${row.map((cell) => clip(cell, 300)).join(" | ")}`;
      if (text.length + line.length > LENGTH) break;
      if (row.some(Boolean)) text += `${line}\n`;
      last = number;
    }
    const other = names.map((n) => `${n || "one sheet"} (${sheets.get(n)?.rows} rows)`).join(", ");
    const more = last < (sheets.get(name)?.rows ?? 0);
    return `Sheets: ${other}. ${head}\n${text ? asPage(name, text) : "Nothing there."}${more ? `\nThere is more. Read on with from ${last + 1}, or use sheet_to_list to get every row.` : ""}`;
  }
  const paged = found.total > 0;
  const start = paged ? Math.max(1, page ?? 1) - 1 : 0;
  if (paged && start >= parts.length)
    throw new ToolProblem(`There are only ${parts.length} pages to read.`);
  const some = await partsOf(c.db, found.id, start, paged ? 60 : 5000);
  const whole = some.map((p) => (p.name ? `[${p.name}]\n${p.text}` : p.text)).join("\n\n");
  const piece = whole.slice(from, from + LENGTH);
  const next = from + piece.length;
  // Counted from the page that was asked for, so reading on needs the same page again.
  const more =
    next < whole.length
      ? `\nThere is more. Read on with ${paged ? `page ${start + 1} and ` : ""}from ${next}.`
      : start + some.length < parts.length
        ? `\nThere is more. Read on with page ${start + some.length + 1}.`
        : "";
  return `${paged ? `${found.total} pages. ` : ""}${head}\n${asPage("", piece)}${more}`.trim();
}

const rowNumber = z.number().int().min(1);

/** What the agent can do with it, while it is on. */
export const documentsTools: Toolbox = {
  /** Takes the place of the plain one, which only knows text. */
  read_file: agentTool({
    description:
      "Read a file the person added, by its ID: PDF, Excel, Word, PowerPoint, CSV, text and more. Tables become a list, which the other list tools can use by name.",
    input: z.object({
      id: z.string(),
      page: rowNumber.optional().describe("For files with pages: start here"),
      sheet: z.string().optional(),
      from: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Read on from here, as the last answer said"),
    }),
    label: () => "Reading a file",
    repeatable: true,
    run: async (c, input, call) => {
      const given = await givenFile(c, input.id.replace(/[^\w-]/g, ""));
      const kind = given && kindOf(given.name, given.mimeType);
      const settings = await settingsOf(c);
      // Plain text and CSV stay as they were, also when that kind is turned off for mail.
      if (!given || !kind || kind === "csv" || kind === "text" || !settings?.[kind])
        return listTools.read_file?.run(
          c,
          { id: input.id, from: input.from },
          call,
        ) as Promise<string>;
      const found = await open(c, input.id);
      if (kind !== "excel" || input.sheet || input.from) return readPart(c, found, input);
      const { sheets } = await shape(c, found);
      const made: string[] = [];
      for (const sheet of [...sheets.keys()].slice(0, 10))
        if (sheets.get(sheet)?.rows) made.push(await toList(c, found, { sheet, name: given.name }));
      return made.join("\n\n") || "There is nothing in this file.";
    },
  }),

  read_attachment: agentTool({
    description:
      "Read a file that came with an email, by the ID that read_mail or search_files gives. For many pages or rows, read on with page, sheet and from.",
    input: z.object({
      id: z.string(),
      page: rowNumber.optional().describe("For files with pages or slides: start here"),
      sheet: z.string().optional().describe("For spreadsheets: which sheet"),
      from: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("For sheets the row to start at. Otherwise as the last answer said"),
    }),
    label: () => "Reading a file from their mail",
    repeatable: true,
    run: async (c, input) => readPart(c, await open(c, input.id), input),
  }),

  sheet_to_list: agentTool({
    description:
      "Turn a sheet of a spreadsheet, from mail or given by the person, into a list with every row, to use with for_each and the other list tools. Do this instead of copying rows by hand.",
    input: z.object({
      id: z.string(),
      sheet: z.string().optional().describe("Leave out for the first one"),
      header_row: rowNumber.optional().describe("The row with the names of the columns, usually 1"),
      name: z.string().optional().describe("What to call the list"),
    }),
    label: ({ name }) => `Making a list${name ? ` called ${name}` : ""} from a spreadsheet`,
    repeatable: true,
    run: async (c, input) => {
      const found = await open(c, input.id);
      return toList(c, found, input);
    },
  }),

  search_files: agentTool({
    description:
      "Search inside the files of their mail by words. It only knows files that have been read before. Gives IDs for read_attachment.",
    input: z.object({ query: z.string() }),
    label: ({ query }) => `Searching files for ${query}`,
    repeatable: true,
    run: async (c, { query }) => {
      await need(c);
      const hits = await searchFiles(c.db, c.userId, query, {
        mailboxId: c.task.mailboxId ?? undefined,
        limit: 15,
      });
      return (
        hits
          .map(
            (h) =>
              `File ${short(h.attachmentId)} "${quote(h.name)}"${h.part ? `, ${quote(h.part)}` : ""}, in conversation ${short(h.threadId)} "${quote(h.subject)}" from ${quote(h.from.name)}, ${localTime(h.sentAt, c.me.timeZone)}:\n${asPage(h.name, h.excerpt)}`,
          )
          .join("\n") || "Nothing found in files that have been read. Try fewer or other words."
      );
    },
  }),

  save_list_as_file: agentTool({
    description:
      "Save a list as an Excel or CSV file. The person can download it, and you can attach it to drafts by its ID.",
    input: z.object({
      list: z.string(),
      format: z.enum(["excel", "csv"]),
      file_name: z.string().max(100).optional(),
      columns: z.array(z.string()).optional().describe("Only these columns, in this order"),
    }),
    label: ({ list, format }) =>
      `Saving ${list} as ${format === "csv" ? "a CSV" : "an Excel"} file`,
    repeatable: true,
    run: async (c, { list, format, file_name, columns }) => {
      await need(c);
      const table = await openTable(c, list);
      const all = table.columns.filter((name) => !name.startsWith("_"));
      const wanted = columns?.map(columnName).filter((name) => all.includes(name));
      if (columns && !wanted?.length)
        throw new ToolProblem(`None of those columns exist. There are: ${all.join(", ")}.`);
      const cells = asRows(wanted ?? all, table.rows.map(visible));
      const base = (file_name ?? table.name).replace(/\.(xlsx|csv)$/i, "").trim() || table.name;
      const csv = format === "csv";
      const saved = await saveFile(c.db, c.userId, {
        name: `${base}.${csv ? "csv" : "xlsx"}`,
        mimeType: csv
          ? "text/csv"
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        data: csv ? makeCsv(cells) : makeExcel([{ name: base, rows: cells }]),
      });
      return `Saved ${table.rows.length} rows as "${saved.name}", file ID ${short(saved.id)}. Attach it to a draft with attach_file, or give it to the person by writing [file:${short(saved.id)}] in your answer, which shows as a link. A file that is not attached to anything is removed after two days.`;
    },
  }),

  attach_file: agentTool({
    description:
      "Attach files to drafts, by ID: files you saved, files the person gave you, or files from their mail.",
    input: z.object({
      drafts: z.array(z.string()).min(1).max(100),
      files: z.array(z.string()).min(1).max(10),
    }),
    label: ({ drafts, files }) =>
      `Attaching ${files.length === 1 ? "a file" : `${files.length} files`} to ${drafts.length === 1 ? "a draft" : `${drafts.length} drafts`}`,
    repeatable: true,
    run: async (c, { drafts, files }) => {
      await need(c);
      const { attachFiles } = await import("./attach");
      return attachFiles(c, drafts, files);
    },
  }),
};

async function toList(
  c: Context,
  found: Document,
  input: { sheet?: string; header_row?: number; name?: string },
) {
  const { sheets } = await shape(c, found);
  const names = [...sheets.keys()];
  if (!names.length) throw new ToolProblem("This file has no tables. Read it as text instead.");
  const sheet = input.sheet
    ? names.find((n) => n.toLowerCase() === input.sheet?.toLowerCase())
    : names[0];
  if (sheet === undefined)
    throw new ToolProblem(`There is no sheet ${input.sheet}. There are: ${names.join(", ")}.`);
  const cells = (await partsOf(c.db, found.id))
    .filter((p) => p.name === sheet)
    .flatMap((p) => p.rows ?? [])
    .slice((input.header_row ?? 1) - 1)
    .filter((row) => row.some(Boolean));
  if (!cells.length) return `The sheet ${sheet} is empty.`;
  // Rows can be wider than their heading.
  const width = Math.max(...cells.map((row) => row.length));
  const head = Array.from({ length: width }, (_, i) => cells[0]?.[i] ?? "");
  const { columns, rows } = toTable([head, ...cells.slice(1)]);
  const file = input.name?.replace(/\.\w+$/, "");
  const name =
    columnName([file, names.length > 1 && sheet].filter(Boolean).join(" ")) ||
    columnName(sheet) ||
    "sheet";
  await saveTable(c, name, columns, rows);
  const saved = await openTable(c, name);
  const lost = rows.length - saved.rows.length;
  const first = saved.rows
    .slice(0, 3)
    .map(
      (row, i) => `${i + 1}. ${columns.map((k) => `${k}: ${clip(row[k] ?? "", 200)}`).join(" | ")}`,
    );
  return `Saved as the list "${name}": ${saved.rows.length} rows, columns ${columns.join(", ")}.${lost > 0 ? ` A list holds at most ${saved.rows.length} rows, so ${lost} were left out.` : ""} ${extras(found)}\nThe first rows:\n${asPage(sheet, first.join("\n"))}`;
}
