import { strToU8, zipSync } from "fflate";
import type { Row } from "../../db/schema";

const inXml = (text: string) =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: XML does not allow these
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/\p{Surrogate}/gu, "")
    .replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** Puts text files into the one archive that an Office file is. */
export const pack = (files: Record<string, string>) =>
  Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, text]) => [
          name,
          strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${text}`),
        ]),
      ),
    ),
  );
export const packageOf = (
  main: string,
  type: string,
  parts: [path: string, type: string][] = [],
) => ({
  "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[
    [main, type] as const,
    ...parts,
  ]
    .map(
      ([path, kind]) =>
        `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`,
    )
    .join("")}</Types>`,
  "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${main}"/></Relationships>`,
});

const columnLetters = (index: number): string =>
  (index >= 26 ? columnLetters(Math.floor(index / 26) - 1) : "") +
  String.fromCharCode(65 + (index % 26));
/** Short plain numbers can be added up in Excel. Codes, phone numbers and dates stay as they are. */
const isNumber = (text: string) => /^-?(0|[1-9]\d{0,9})(\.\d{1,6})?$/.test(text);

/** Several sheets in one Excel file. The first row of each is its heading. */
export function makeExcel(sheets: { name: string; rows: string[][] }[]): Buffer {
  const used = new Set<string>();
  const names = sheets.map(({ name }, i) => {
    // Excel allows 31 characters, a few signs less, and no name twice.
    const base =
      name
        .replace(/[\\/?*[\]:]/g, " ")
        .trim()
        .slice(0, 28) || `Sheet ${i + 1}`;
    let unique = base;
    for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${base} ${n}`;
    used.add(unique.toLowerCase());
    return unique;
  });
  const sheetXml = ({ rows }: { rows: string[][] }) => {
    const widths = Array.from({ length: Math.max(1, ...rows.map((r) => r.length)) }, (_, column) =>
      Math.min(60, Math.max(8, ...rows.slice(0, 100).map((r) => (r[column] ?? "").length + 2))),
    );
    const cells = rows.map(
      (row, r) =>
        `<row r="${r + 1}">${row
          .map((text, c) => {
            const at = `r="${columnLetters(c)}${r + 1}"${r === 0 ? ' s="1"' : ""}`;
            return !text
              ? ""
              : isNumber(text)
                ? `<c ${at}><v>${text}</v></c>`
                : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${inXml(text.slice(0, 32_000))}</t></is></c>`;
          })
          .join("")}</row>`,
    );
    return `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths
      .map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`)
      .join("")}</cols><sheetData>${cells.join("")}</sheetData></worksheet>`;
  };
  const relation = (id: number, type: string, target: string) =>
    `<Relationship Id="rId${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  return pack({
    ...packageOf("xl/workbook.xml", "spreadsheetml.sheet.main", [
      ["xl/styles.xml", "spreadsheetml.styles"],
      ...sheets.map(
        (_, i) =>
          [`xl/worksheets/sheet${i + 1}.xml`, "spreadsheetml.worksheet"] as [string, string],
      ),
    ]),
    "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names
      .map((name, i) => `<sheet name="${inXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => relation(i + 1, "worksheet", `worksheets/sheet${i + 1}.xml`))
      .join("")}${relation(sheets.length + 1, "styles", "styles.xml")}</Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
    ...Object.fromEntries(
      sheets.map((sheet, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet)]),
    ),
  });
}

/** Rows with commas. A cell that a spreadsheet would run as a formula is made harmless. */
export const makeCsv = (rows: string[][]): Buffer =>
  Buffer.from(
    // Excel only recognizes the letters of other languages with this mark in front.
    `\ufeff${rows
      .map((row) =>
        row
          .map((cell) => (/^[=+\-@\t]/.test(cell) && !isNumber(cell) ? `'${cell}` : cell))
          .map((cell) => (/[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
          .join(","),
      )
      .join("\r\n")}\r\n`,
  );

export const asRows = (columns: string[], rows: Row[]) => [
  columns,
  ...rows.map((row) => columns.map((column) => row[column] ?? "")),
];

/** Paragraphs in a Word file, for the sample mailbox and for tests. */
export const makeWord = (paragraphs: string[], table: string[][] = []) =>
  pack({
    ...packageOf("word/document.xml", "wordprocessingml.document.main"),
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs
      .map((text) => `<w:p><w:r><w:t xml:space="preserve">${inXml(text)}</w:t></w:r></w:p>`)
      .join("")}${
      table.length
        ? `<w:tbl>${table
            .map(
              (row) =>
                `<w:tr>${row.map((cell) => `<w:tc><w:p><w:r><w:t>${inXml(cell)}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`,
            )
            .join("")}</w:tbl>`
        : ""
    }</w:body></w:document>`,
  });

/** Lines of text on the pages of a PDF, for the sample mailbox and for tests. */
export function makePdf(pages: string[][]): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  for (const [i, lines] of pages.entries()) {
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    );
    const drawn = lines.map((line, n) => {
      const text = line.replace(/[\\()]/g, "\\$&");
      return `BT /F1 ${n === 0 ? 18 : 11} Tf 60 ${770 - n * 22} Td (${text}) Tj ET`;
    });
    const stream = drawn.join("\n");
    add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
  }
  let file = "%PDF-1.4\n";
  const places = objects.map((body, i) => {
    const place = Buffer.byteLength(file, "latin1");
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return place;
  });
  const start = Buffer.byteLength(file, "latin1");
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places
    .map((place) => `${String(place).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(file, "latin1");
}
