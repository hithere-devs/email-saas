import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { agentEvent, agentTable, type Row } from "../../db/schema";
import { readFile } from "../../mail/files";
import { tidyText } from "../../mail/html";
import { columnName, parseCsv, toTable } from "../csv";
import { madeUpLinks, markOutside } from "../outside";
import { agentTool, type Context, short, type Toolbox, ToolProblem } from "../tool";
import { helper } from "./web";

export const MAX_ROWS = 2000;
const cell = (value: unknown) => String(value ?? "").trim();

export async function openTable({ db, task }: Context, name: string) {
  const [found] = await db
    .select()
    .from(agentTable)
    .where(and(eq(agentTable.taskId, task.id), eq(agentTable.name, columnName(name))));
  if (!found) {
    const have = await db
      .select({ name: agentTable.name })
      .from(agentTable)
      .where(eq(agentTable.taskId, task.id));
    throw new ToolProblem(
      `There is no list called ${name}. ${have.length ? `There are: ${have.map((t) => t.name).join(", ")}.` : "Make one first."}`,
    );
  }
  return found;
}
export async function saveTable(
  { db, task }: Context,
  name: string,
  columns: string[],
  rows: Row[],
) {
  const values = { columns, rows: rows.slice(0, MAX_ROWS), updatedAt: new Date() };
  await db
    .insert(agentTable)
    .values({ taskId: task.id, name: columnName(name) || "list", ...values })
    .onConflictDoUpdate({ target: [agentTable.taskId, agentTable.name], set: values });
}
/** Saves one row as soon as it is ready, so nothing is lost when a long job is cut off. */
export const saveRow = ({ db }: Context, tableId: string, index: number, row: Row) =>
  db
    .update(agentTable)
    .set({
      rows: sql`jsonb_set(${agentTable.rows}, ${`{${index}}`}::text[], ${JSON.stringify(row)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(agentTable.id, tableId));

const show = (rows: Row[], from: number, length = 300) =>
  rows
    .map(
      (row, i) =>
        `${from + i}. ${Object.entries(row)
          .map(([k, v]) => `${k}: ${v.length > length ? `${v.slice(0, length)}...` : v}`)
          .join(" | ")}`,
    )
    .join("\n");

/** Files the person gave with their messages. */
async function findOwnFile(c: Context, ref: string) {
  const events = await c.db
    .select({ fileIds: agentEvent.fileIds })
    .from(agentEvent)
    .where(eq(agentEvent.taskId, c.task.id));
  const id = events.flatMap((e) => e.fileIds).find((f) => f.startsWith(ref));
  return id ? readFile(c.db, c.userId, id) : null;
}

export const listTools: Toolbox = {
  read_file: agentTool({
    description:
      "Read a file the person added, by its ID. Spreadsheet files (CSV) become a list, which the other list tools can use by name.",
    input: z.object({ id: z.string(), from: z.number().int().min(0).optional() }),
    label: () => "Reading a file",
    repeatable: true,
    run: async (c, { id, from = 0 }) => {
      const found = await findOwnFile(c, id.trim());
      if (!found) throw new ToolProblem("There is no file with that ID in this task.");
      const text = found.data.toString("utf8");
      if (text.includes("\u0000"))
        throw new ToolProblem(
          "This file is not plain text. Ask the person for it as CSV or text instead.",
        );
      if (/\.(csv|tsv)$/i.test(found.name) || /csv|tab-separated/.test(found.mimeType)) {
        const { columns, rows } = toTable(parseCsv(text));
        const name = columnName(found.name.replace(/\.\w+$/, "")) || "list";
        await saveTable(c, name, columns, rows);
        return `Saved as the list "${name}": ${rows.length} rows, columns ${columns.join(", ")}. The first rows:\n${show(rows.slice(0, 3), 1)}`;
      }
      const clean = tidyText(text);
      const part = clean.slice(from, from + 12_000);
      return `${part}${from + part.length < clean.length ? `\n\nThere is more. Read on with from ${from + part.length}.` : ""}`;
    },
  }),

  save_list: agentTool({
    description:
      "Save a list with named columns to work through later, or add rows to one. Use it for anything with more than a few items.",
    input: z.object({
      name: z.string(),
      rows: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
      add: z
        .boolean()
        .optional()
        .describe("Add to the list that is there, instead of replacing it"),
    }),
    label: ({ name, rows }) => `Saving ${rows.length} rows in ${name}`,
    repeatable: true,
    run: async (c, { name, rows, add }) => {
      const clean = rows.map(
        (row) =>
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => [columnName(k) || "value", cell(v)]),
          ) as Row,
      );
      const before = add ? await openTable(c, name).catch(() => null) : null;
      // After a restart the same rows may be added again. They count once.
      const known = new Set(before?.rows.map((r) => JSON.stringify(r)));
      const all = [...(before?.rows ?? []), ...clean.filter((r) => !known.has(JSON.stringify(r)))];
      const columns = [...new Set(all.flatMap((r) => Object.keys(r)))];
      await saveTable(c, name, columns, all);
      return `The list "${columnName(name)}" has ${all.length} rows, columns ${columns.join(", ")}.`;
    },
  }),

  read_list: agentTool({
    description: "Read rows of a saved list. Numbers start at 1.",
    input: z.object({
      name: z.string(),
      from: z.number().int().min(1).optional(),
      count: z.number().int().min(1).max(50).optional(),
      columns: z.array(z.string()).optional().describe("Only these columns"),
    }),
    label: ({ name }) => `Reading the list ${name}`,
    repeatable: true,
    run: async (c, { name, from = 1, count = 10, columns }) => {
      const table = await openTable(c, name);
      const keep = columns?.map(columnName);
      const rows = table.rows
        .slice(from - 1, from - 1 + count)
        .map((row) =>
          keep ? Object.fromEntries(Object.entries(row).filter(([k]) => keep.includes(k))) : row,
        );
      return `${table.rows.length} rows, columns ${table.columns.join(", ")}.\n${show(rows, from, 1500)}`;
    },
  }),

  for_each: agentTool({
    description:
      "Do the same work for every row of a list, side by side. A helper gets one row and your instruction, may look things up on the web, and fills in the new columns you name. Use it to research, write, sort or check many things. Give the helper everything it needs in the instruction, because it sees nothing else: who the person is, the goal, the tone, and what to leave out.",
    input: z.object({
      list: z.string(),
      instruction: z.string().min(10),
      fill_in: z
        .record(z.string(), z.string())
        .describe("The new columns, each with what belongs in it"),
      web: z.boolean().describe("Whether the helper may search and read the web"),
      only_rows: z.array(z.number().int()).optional().describe("Only these row numbers, for a try"),
    }),
    label: ({ list, instruction }) =>
      `Working through ${list}: ${instruction.replace(/\s+/g, " ").slice(0, 80)}`,
    unsure: async (c, { instruction, web }) =>
      web && (await madeUpLinks(c, instruction)).length > 0,
    preview: async (_, input) => input,
    repeatable: true,
    run: async (c, { list, instruction, fill_in, web, only_rows }, call) => {
      const table = await openTable(c, list);
      // What helpers bring back from the web is in the list from here on.
      if (web) await markOutside(c);
      const fields = Object.fromEntries(
        Object.entries(fill_in).map(([k, v]) => [columnName(k), v] as const),
      );
      const names = Object.keys(fields).filter(Boolean);
      if (!names.length) throw new ToolProblem("Name at least one column to fill in.");
      const added = [...names, ...(web ? ["sources"] : []), "problem"];
      const columns = [...new Set([...table.columns, ...added])];
      await c.db.update(agentTable).set({ columns }).where(eq(agentTable.id, table.id));

      const chosen = only_rows
        ? only_rows.map((n) => n - 1).filter((i) => i >= 0 && i < table.rows.length)
        : table.rows.map((_, i) => i);
      // Marks which rows this very call has finished, so it can carry on after a restart.
      const finished = (row?: Row) => row?.[`_${short(call.id)}`] === "1";
      const todo = chosen.filter((i) => !finished(table.rows[i]));
      let done = chosen.length - todo.length;
      let failed = 0;
      await call.progress(done, chosen.length);
      const queue = [...todo];
      const work = async () => {
        for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
          c.signal.throwIfAborted();
          const row = Object.fromEntries(
            Object.entries(table.rows[i] ?? {}).filter(
              ([k]) => !k.startsWith("_") && k !== "problem",
            ),
          );
          let extra: Row;
          try {
            const { values, sources } = await helper(c, { instruction, row, fields, web });
            extra = { ...values, ...(web && { sources: sources.join(" ") }), problem: "" };
          } catch (error) {
            if (c.signal.aborted) throw error;
            failed++;
            extra = { problem: error instanceof Error ? error.message.slice(0, 200) : "Failed" };
          }
          await saveRow(c, table.id, i, { ...row, ...extra, [`_${short(call.id)}`]: "1" });
          await call.progress(++done, chosen.length);
        }
      };
      await Promise.all(Array.from({ length: Math.min(c.atOnce, queue.length) }, work));
      const after = await openTable(c, list);
      const sample = chosen
        .slice(0, 2)
        .flatMap((i) => (after.rows[i] ? [visible(after.rows[i])] : []));
      return `Filled in ${names.join(", ")} for ${chosen.length - failed} of ${chosen.length} rows of "${after.name}".${failed ? ` ${failed} had a problem, see the column problem.` : ""} For example:\n${show(sample, (chosen[0] ?? 0) + 1, 800)}`;
    },
  }),
};
/** Without the marks that only this file uses. */
export const visible = (row: Row) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith("_"))) as Row;
