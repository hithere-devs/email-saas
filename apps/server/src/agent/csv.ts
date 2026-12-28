import type { Row } from "../db/schema";

/** Reads comma, semicolon or tab separated text, also with quotes and line breaks inside cells. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const first = clean.split("\n", 1)[0] ?? "";
  const count = (c: string) => first.split(c).length;
  const mark = [",", ";", "\t"].reduce((best, c) => (count(c) > count(best) ? c : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (clean[i + 1] === '"') cell += clean[i++];
      else quoted = false;
    } else if (c === '"' && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (c === mark || c === "\n") {
      row.push(cell.trim());
      cell = "";
      if (c === "\n") {
        rows.push(row);
        row = [];
      }
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell.trim()]);
  return rows.filter((r) => r.some(Boolean));
}

/** Names a column the way the model can type it back without mistakes. */
export const columnName = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

/** The first line holds the names of the columns. */
export function toTable(cells: string[][]): { columns: string[]; rows: Row[] } {
  const [head = [], ...body] = cells;
  const columns: string[] = [];
  for (const [i, name] of head.entries()) {
    const base = columnName(name) || `column_${i + 1}`;
    let unique = base;
    for (let n = 2; columns.includes(unique); n++) unique = `${base}_${n}`;
    columns.push(unique);
  }
  const rows = body.map((cells) => Object.fromEntries(columns.map((c, i) => [c, cells[i] ?? ""])));
  return { columns, rows };
}
