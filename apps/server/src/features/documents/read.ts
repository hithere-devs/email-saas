import { unzipSync } from "fflate";
import { parseCsv } from "../../agent/csv.ts";
import { htmlToText, tidyText } from "../../mail/html.ts";
import { type DocumentKind, kindOf } from "./kinds.ts";
import { type Attributes, walk } from "./xml.ts";

/*
 * Takes the words out of a file. This runs in a thread of its own (see read-worker.ts), because the
 * files come from strangers. Formulas and macros are never run, and nothing a file points to is ever
 * fetched. The imports carry their endings, so the thread can start without a build.
 */

export type Limits = {
  /** Pages, slides or, for text without pages, as much as that many pages would hold. */
  pages: number;
  /** Rows of each sheet. */
  rows: number;
};
export type Part = {
  /** "Page 3", "Slide 2", or the name of the sheet. Empty when a file has no such thing. */
  name: string;
  text: string;
  /** Set for sheets. */
  rows?: string[][];
  /** The number of the first of these rows. */
  first?: number;
};
export type Reading = {
  kind: DocumentKind;
  parts: Part[];
  /** How many pages, slides or sheets the file has, when it has any. */
  total: number;
  /** Something was left out, because the file is larger than the limits. */
  cut: boolean;
  /** What the person should know about it, in plain words. */
  note: string | null;
};
export class ReadProblem extends Error {}

const ROWS_IN_PART = 200;
const TEXT_IN_PART = 6000;
const TEXT_ON_PAGE = 3000;
const MAX_TEXT = 6_000_000;
const MAX_CELLS = 600_000;
const MAX_COLUMNS = 200;
const MAX_CELL = 5000;
/** How large the insides of an Office file may be. A tiny file can claim to hold gigabytes. */
const MAX_ENTRY = 80_000_000;
const MAX_INSIDE = 160_000_000;

type File = { name: string; mimeType: string; data: Uint8Array };

export async function readDocument(file: File, limits: Limits): Promise<Reading> {
  const kind = kindOf(file.name, file.mimeType);
  if (!kind) throw new ReadProblem("This kind of file can't be read here.");
  const { data } = file;
  if (
    ["pdf", "excel", "word", "slides"].includes(kind) &&
    startsWith(data, [0xd0, 0xcf, 0x11, 0xe0])
  )
    throw new ReadProblem(
      "This file is locked with a password, or it was saved in an old format. Save it again in a current format, without a password.",
    );
  if (kind === "pdf") return readPdf(data, limits);
  if (kind === "excel") return readExcel(data, limits);
  if (kind === "word") return readWord(data, limits);
  if (kind === "slides") return readSlides(data, limits);
  if (kind === "mail") return readMail(data, limits);
  const text = asText(data);
  if (kind === "csv") {
    const cells = parseCsv(text);
    const kept = cells.slice(0, limits.rows);
    return sheets(kind, [{ name: "", rows: kept, total: cells.length }]);
  }
  return written(kind, kind === "web" ? htmlToText(text) : clean(text), limits);
}

const startsWith = (data: Uint8Array, bytes: number[]) => bytes.every((b, i) => data[i] === b);
/** Postgres cannot store the empty character, and other control characters mean nothing to a reader. */
const clean = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what is removed
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/\p{Surrogate}/gu, "");

function asText(data: Uint8Array) {
  if (startsWith(data, [0xff, 0xfe])) return new TextDecoder("utf-16le").decode(data);
  if (startsWith(data, [0xfe, 0xff])) return new TextDecoder("utf-16be").decode(data);
  if (data.subarray(0, 4000).includes(0))
    throw new ReadProblem("This is not a text file, whatever its name says.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("windows-1252").decode(data);
  }
}

/** Text without pages, in pieces that end where a paragraph ends. */
function written(kind: DocumentKind, text: string, limits: Limits): Reading {
  const most = Math.min(MAX_TEXT, limits.pages * TEXT_ON_PAGE);
  const kept = text.slice(0, most);
  const parts: Part[] = [];
  for (let at = 0; at < kept.length; ) {
    const end = at + TEXT_IN_PART;
    const stop = end >= kept.length ? kept.length : kept.lastIndexOf("\n", end);
    const next = stop > at ? stop : end;
    const piece = kept.slice(at, next).trim();
    if (piece) parts.push({ name: "", text: piece });
    at = next;
  }
  return {
    kind,
    parts,
    total: 0,
    cut: text.length > most,
    note: parts.length ? null : "There are no words in this file.",
  };
}

/* PDF */

async function readPdf(data: Uint8Array, limits: Limits): Promise<Reading> {
  const { extractFormFields, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(data, {
    // Fonts and pictures are not needed for words, and nothing may be compiled or looked up.
    disableFontFace: true,
    useSystemFonts: false,
    isEvalSupported: false,
    verbosity: 0,
  } as Parameters<typeof getDocumentProxy>[1]).catch((error: Error) => {
    throw error.name === "PasswordException"
      ? new ReadProblem("This PDF is locked with a password.")
      : new ReadProblem("This PDF is damaged and can't be read.");
  });
  const filled = new Map<number, string[]>();
  for (const field of await extractFormFields(pdf).catch(() => []))
    if (field.value && field.value !== "Off" && field.pageNumber && field.type !== "button")
      filled.set(field.pageNumber, [
        ...(filled.get(field.pageNumber) ?? []),
        `${field.name}: ${field.value}`,
      ]);
  const parts: Part[] = [];
  let length = 0;
  const count = Math.min(pdf.numPages, limits.pages);
  for (let n = 1; n <= count && length < MAX_TEXT; n++) {
    const page = await pdf.getPage(n);
    const { items } = await page.getTextContent();
    const text = lines(items as Item[]);
    const form = filled.get(n);
    const whole = clean(
      [text, form && `Filled in on this page:\n${form.join("\n")}`].filter(Boolean).join("\n\n"),
    );
    length += whole.length;
    // An empty page is kept, so the numbers stay those of the file.
    parts.push({ name: `Page ${n}`, text: whole });
    page.cleanup();
  }
  const words = parts.reduce((sum, part) => sum + part.text.replace(/\s/g, "").length, 0);
  return {
    kind: "pdf",
    parts,
    total: pdf.numPages,
    cut: parts.length < pdf.numPages,
    note:
      words < parts.length * 3
        ? "This looks like a scan: the pages are pictures, so there is no text to read."
        : null,
  };
}

type Item = {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
};
/** Puts the pieces of a page back into lines. A wide gap stays visible, as between table columns. */
function lines(items: Item[]) {
  let text = "";
  let last: { x: number; y: number } | null = null;
  for (const { str = "", hasEOL, transform = [], width = 0, height = 0 } of items) {
    const [x = 0, y = 0] = transform.slice(4);
    if (str && last && !text.endsWith("\n")) {
      if (Math.abs(y - last.y) > (height || 8) * 0.6) text += "\n";
      else if (x - last.x > (height || 8) * 1.2) text += "  ";
      else if (x - last.x > (height || 8) * 0.15 && !/\s$/.test(text) && !/^\s/.test(str))
        text += " ";
    }
    text += str;
    if (hasEOL) text += "\n";
    if (str) last = { x: x + width, y };
  }
  return tidyText(text);
}

/* Office files are zip archives of XML. */

function unpack(data: Uint8Array, wanted: (name: string) => boolean) {
  if (!startsWith(data, [0x50, 0x4b]))
    throw new ReadProblem("This file is damaged and can't be read.");
  let total = 0;
  const found = unzipSync(data, {
    filter: ({ name, originalSize }) => {
      if (!wanted(name)) return false;
      total += originalSize;
      if (originalSize > MAX_ENTRY || total > MAX_INSIDE)
        throw new ReadProblem("This file is too large inside to be read safely.");
      return true;
    },
  });
  const decoder = new TextDecoder();
  return {
    names: Object.keys(found),
    read(name: string) {
      const bytes = found[name.replace(/^\//, "")];
      return bytes ? decoder.decode(bytes) : "";
    },
  };
}
type Archive = ReturnType<typeof unpack>;

/** Which file in the archive each short name stands for. */
function relations(archive: Archive, path: string) {
  const folder = path.split("/").slice(0, -1);
  const targets = new Map<string, { target: string; type: string }>();
  walk(archive.read([...folder, "_rels", `${path.split("/").at(-1)}.rels`].join("/")), {
    open(name, { Id, Target, Type = "", TargetMode }) {
      // Anything outside the file is left alone.
      if (name !== "Relationship" || !Id || !Target || TargetMode === "External") return;
      const steps = Target.startsWith("/") ? [] : [...folder];
      for (const step of Target.split("/"))
        if (step === "..") steps.pop();
        else if (step && step !== ".") steps.push(step);
      targets.set(Id, { target: steps.join("/"), type: Type.split("/").at(-1) ?? "" });
    },
  });
  return targets;
}

function readWord(data: Uint8Array, limits: Limits): Reading {
  const archive = unpack(data, (name) => /^word\/(document|footnotes|endnotes)\.xml$/.test(name));
  const main = wordText(archive.read("word/document.xml"));
  const notes = ["word/footnotes.xml", "word/endnotes.xml"]
    .map((name) => wordText(archive.read(name)))
    .filter(Boolean);
  return written("word", clean([main, ...notes.map((n) => `Notes:\n${n}`)].join("\n\n")), limits);
}

function wordText(xml: string) {
  let text = "";
  let inText = false;
  let line = "";
  /** The cells of the row being read, for each table inside another. */
  const rows: string[][] = [];
  walk(xml, {
    open(name) {
      if (name === "t") inText = true;
      else if (name === "tab") line += "  ";
      else if (name === "br" || name === "cr") line += "\n";
      else if (name === "numPr") line = `- ${line}`;
      else if (name === "tr") rows.push([]);
      else if (name === "tc") line = "";
    },
    close(name) {
      if (name === "t") inText = false;
      else if (name === "p") {
        const row = rows.at(-1);
        if (row) line += " ";
        else {
          text += `${line.trimEnd()}\n\n`;
          line = "";
        }
      } else if (name === "tc") {
        rows.at(-1)?.push(line.replace(/\s+/g, " ").trim());
        line = "";
      } else if (name === "tr") {
        const cells = rows.pop() ?? [];
        const whole = cells.join("  ");
        if (rows.length) line = whole;
        else text += `${whole}\n`;
      } else if (name === "tbl" && !rows.length) text += "\n";
    },
    text(piece) {
      if (inText) line += piece;
    },
  });
  return tidyText(text + line);
}

function readSlides(data: Uint8Array, limits: Limits): Reading {
  const archive = unpack(data, (name) =>
    /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/(_rels\/)?[^/]+|notesSlides\/[^/]+)$/.test(
      name,
    ),
  );
  const links = relations(archive, "ppt/presentation.xml");
  const order: string[] = [];
  walk(archive.read("ppt/presentation.xml"), {
    open(name, attributes) {
      const id = name === "sldId" && relationId(attributes);
      const slide = id && links.get(id)?.target;
      if (slide) order.push(slide);
    },
  });
  const parts = order.slice(0, limits.pages).map((path, i): Part => {
    const note = [...relations(archive, path).values()].find((r) => r.type === "notesSlide");
    // The number of the slide stands in its notes as well, and says nothing.
    const spoken =
      note &&
      slideText(archive.read(note.target))
        .replace(/\n?\d+$/, "")
        .trim();
    return {
      name: `Slide ${i + 1}`,
      text: clean(
        [slideText(archive.read(path)), spoken && `Notes: ${spoken}`].filter(Boolean).join("\n\n"),
      ),
    };
  });
  return {
    kind: "slides",
    parts,
    total: order.length,
    cut: order.length > parts.length,
    note: parts.some((p) => p.text) ? null : "There is no text on these slides, only pictures.",
  };
}
const relationId = (attributes: Attributes) =>
  Object.entries(attributes).find(([key]) => key.endsWith(":id"))?.[1];

function slideText(xml: string) {
  let text = "";
  let inText = false;
  walk(xml, {
    open(name) {
      if (name === "t") inText = true;
      else if (name === "br") text += "\n";
    },
    close(name) {
      if (name === "t") inText = false;
      else if (name === "p") text += "\n";
      else if (name === "tc") text = `${text.trimEnd()}  `;
      else if (name === "tr") text = `${text.trimEnd()}\n`;
    },
    text(piece) {
      if (inText) text += piece;
    },
  });
  return tidyText(text);
}

type Sheet = { name: string; rows: string[][]; total: number };
function sheets(kind: DocumentKind, all: Sheet[], total = all.length): Reading {
  const parts = all.flatMap(({ name, rows }) => {
    const pieces: Part[] = [];
    for (let at = 0; at < rows.length || at === 0; at += ROWS_IN_PART) {
      const some = rows
        .slice(at, at + ROWS_IN_PART)
        .map((row) => row.map((cell) => clean(cell).slice(0, MAX_CELL)));
      const text = some
        .map((row) => row.filter(Boolean).join("  "))
        .filter(Boolean)
        .join("\n");
      pieces.push({ name, rows: some, first: at + 1, text });
    }
    return pieces;
  });
  return {
    kind,
    parts,
    total,
    cut: all.length < total || all.some((sheet) => sheet.total > sheet.rows.length),
    note: all.some((sheet) => sheet.rows.length) ? null : "There is nothing in this file.",
  };
}

function readExcel(data: Uint8Array, limits: Limits): Reading {
  const archive = unpack(data, (name) =>
    /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/i.test(
      name,
    ),
  );
  const links = relations(archive, "xl/workbook.xml");
  const found: { name: string; path: string }[] = [];
  let from1904 = false;
  walk(archive.read("xl/workbook.xml"), {
    open(name, attributes) {
      if (name === "workbookPr") from1904 = /^(1|true)$/.test(attributes.date1904 ?? "");
      if (name !== "sheet") return;
      const path = links.get(relationId(attributes) ?? "")?.target;
      const hidden = attributes.state && attributes.state !== "visible";
      if (path)
        found.push({ name: `${attributes.name ?? "Sheet"}${hidden ? " (hidden)" : ""}`, path });
    },
  });
  if (!found.length) throw new ReadProblem("This file is damaged and can't be read.");
  const shared = sharedTexts(archive.read("xl/sharedStrings.xml"));
  const formats = cellFormats(archive.read("xl/styles.xml"));
  const room = { cells: MAX_CELLS };
  const read = found.map(({ name, path }) => ({
    name,
    ...sheetRows(archive.read(path), { shared, formats, from1904, most: limits.rows, room }),
  }));
  return sheets("excel", read);
}

function sharedTexts(xml: string) {
  const texts: string[] = [];
  let current = "";
  let inText = false;
  let phonetic = false;
  walk(xml, {
    open(name) {
      if (name === "si") current = "";
      else if (name === "t") inText = true;
      else if (name === "rPh") phonetic = true;
    },
    close(name) {
      if (name === "t") inText = false;
      else if (name === "rPh") phonetic = false;
      else if (name === "si") texts.push(current);
    },
    text(piece) {
      if (inText && !phonetic) current += piece;
    },
  });
  return texts;
}

type Format = "number" | "date" | "time" | "moment" | "percent";
/** Excel keeps dates as plain numbers. Only the look of a cell says that it is a date. */
function cellFormats(xml: string): Format[] {
  const own = new Map<number, string>();
  const formats: Format[] = [];
  let inCells = false;
  walk(xml, {
    open(name, attributes) {
      if (name === "numFmt") own.set(Number(attributes.numFmtId), attributes.formatCode ?? "");
      else if (name === "cellXfs") inCells = true;
      else if (name === "xf" && inCells) {
        const id = Number(attributes.numFmtId ?? 0);
        formats.push(own.has(id) ? formatOf(own.get(id) as string) : builtIn(id));
      }
    },
    close(name) {
      if (name === "cellXfs") inCells = false;
    },
  });
  return formats;
}
const builtIn = (id: number): Format =>
  id === 9 || id === 10
    ? "percent"
    : id === 22
      ? "moment"
      : (id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)
        ? "date"
        : (id >= 18 && id <= 21) || (id >= 45 && id <= 47)
          ? "time"
          : "number";
function formatOf(code: string): Format {
  // Words in quotes, colours and currencies are not part of the pattern.
  const pattern =
    code
      .replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")
      .split(";")[0]
      ?.toLowerCase() ?? "";
  const day = /[yd]/.test(pattern);
  const hour = /[hs]/.test(pattern);
  if (day) return hour ? "moment" : "date";
  if (hour) return "time";
  if (/^[^0#]*m/.test(pattern)) return "date";
  return pattern.includes("%") ? "percent" : "number";
}

function shownNumber(value: string, format: Format, from1904: boolean) {
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number)) return value;
  if (format === "percent") return `${tidyNumber(number * 100)}%`;
  if (format === "number" || number < 0 || number > 2_958_465) return tidyNumber(number);
  const days = number + (from1904 ? 1462 : 0);
  // Excel believes that 1900 was a leap year, so the first two months are a day off.
  const moment = new Date(Math.round((days - 25_569 + (days < 60 ? 1 : 0)) * 86_400) * 1000);
  const iso = moment.toISOString();
  const time = iso.slice(11, iso.slice(17, 19) === "00" ? 16 : 19);
  if (format === "time") return time;
  return format === "date" || time === "00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}
/** 0.1 + 0.2 is saved as 0.30000000000000004, and shown as 0.3. */
const tidyNumber = (number: number) => String(Number(number.toPrecision(15)));

const columnOf = (cell: string) => {
  let column = 0;
  for (const c of cell) {
    const code = c.charCodeAt(0);
    if (code < 65 || code > 90) break;
    column = column * 26 + code - 64;
  }
  return column - 1;
};

function sheetRows(
  xml: string,
  options: {
    shared: string[];
    formats: Format[];
    from1904: boolean;
    most: number;
    room: { cells: number };
  },
) {
  const { shared, formats, from1904, most, room } = options;
  const rows: string[][] = [];
  let total = 0;
  let row: string[] = [];
  let cell = { at: 0, type: "", format: "number" as Format };
  let value = "";
  let taking = false;
  walk(xml, {
    open(name, attributes) {
      if (name === "row") {
        row = [];
        // Empty rows are not in the file. A few are put back, so the numbers match what Excel shows.
        const number = Number(attributes.r ?? 0);
        const gap = number - 1 - Math.max(rows.length, total);
        if (gap > 0 && gap <= 1000)
          for (let i = 0; i < gap; i++) {
            total++;
            if (rows.length < most) rows.push([]);
          }
      } else if (name === "c") {
        const at = attributes.r ? columnOf(attributes.r) : row.length;
        cell = {
          at,
          type: attributes.t ?? "",
          format: formats[Number(attributes.s ?? 0)] ?? "number",
        };
        value = "";
      } else if (name === "v" || name === "t") taking = true;
    },
    close(name) {
      if (name === "v" || name === "t") taking = false;
      else if (name === "c") {
        if (!value || cell.at < 0 || cell.at >= MAX_COLUMNS || room.cells <= 0) return;
        const text =
          cell.type === "s"
            ? (shared[Number(value)] ?? "")
            : cell.type === "b"
              ? value === "1"
                ? "Yes"
                : "No"
              : cell.type === "" || cell.type === "n"
                ? shownNumber(value, cell.format, from1904)
                : value;
        while (row.length < cell.at) row.push("");
        row[cell.at] = text.trim();
        room.cells--;
      } else if (name === "row") {
        total++;
        if (rows.length < most && room.cells > 0) rows.push(row);
      }
    },
    text(piece) {
      if (taking) value += piece;
    },
  });
  // Files often end in rows that only have a colour.
  const filled = (r: string[]) => r.some(Boolean);
  while (rows.length && !filled(rows.at(-1) as string[])) {
    rows.pop();
    total--;
  }
  return { rows, total: Math.max(total, rows.length) };
}

async function readMail(data: Uint8Array, limits: Limits): Promise<Reading> {
  const { default: PostalMime } = await import("postal-mime");
  const mail = await PostalMime.parse(data as unknown as ArrayBuffer);
  const people = (list: { name?: string; address?: string }[] = []) =>
    list.map((p) => [p.name, p.address && `<${p.address}>`].filter(Boolean).join(" ")).join(", ");
  const head = [
    mail.from && `From: ${people([mail.from as { name?: string; address?: string }])}`,
    mail.to?.length && `To: ${people(mail.to as { name?: string; address?: string }[])}`,
    mail.date && `Sent: ${mail.date.slice(0, 16).replace("T", " ")}`,
    mail.subject && `Subject: ${mail.subject}`,
    mail.attachments.length > 0 &&
      `Files: ${mail.attachments.map((a) => a.filename || a.mimeType).join(", ")}`,
  ].filter(Boolean);
  const body = mail.html ? htmlToText(mail.html) : (mail.text ?? "");
  return written("mail", clean(`${head.join("\n")}\n\n${tidyText(body)}`), limits);
}
