const entities = new Map(
  Object.entries({
    nbsp: " ",
    ensp: " ",
    emsp: " ",
    thinsp: " ",
    zwnj: "\u200c",
    zwj: "\u200d",
    shy: "",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    amp: "&",
    lsquo: "\u2018",
    rsquo: "\u2019",
    ldquo: "\u201c",
    rdquo: "\u201d",
    ndash: "\u2013",
    mdash: "\u2014",
    hellip: "\u2026",
    bull: "\u2022",
    middot: "\u00b7",
    copy: "\u00a9",
    reg: "\u00ae",
    euro: "\u20ac",
    pound: "\u00a3",
  }),
);

function decodeEntity(whole: string, name: string) {
  if (!name.startsWith("#")) return entities.get(name) ?? whole;
  const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
  // Postgres cannot store the first of these, and the last ones are not characters.
  return code > 0 && code < 0x110000 && !(code >= 0xd800 && code < 0xe000)
    ? String.fromCodePoint(code)
    : "";
}

/** Characters nobody can see. Newsletters use rows of them to push text out of the preview. */
const invisible =
  /\u00ad|\u034f|\u061c|\u180e|\u200b|\u200e|\u200f|[\u202a-\u202e]|[\u2060-\u2064]|[\u2066-\u2069]|\ufeff/g;
/** These two join or part letters in some alphabets, and hold emoji together. Elsewhere they are padding. */
const strayJoiner =
  /(?<![\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d]|[\u200c\u200d](?![\p{L}\p{M}\p{Extended_Pictographic}])/gu;

/** Closes the gaps that designed mail leaves behind: at most one empty line, and no indentation. */
export const tidyText = (text: string) =>
  text
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(invisible, "")
    .replace(strayJoiner, "")
    // Two spaces are kept, because they stand between the cells of a table.
    .replace(/[^\S\n]+/g, (run) => (run.length > 1 ? "  " : " "))
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    // A list item whose text starts on the next line.
    .replace(/^-\n+(?=[^\s-])/gm, "- ")
    .trim();

/** Readable plain text for search, previews and AI. Never used for display as HTML. */
export function htmlToText(html: string) {
  return tidyText(
    html
      .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
      .replace(/<(style|script|head|title)[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/\s+/g, (run) => (run.includes("\n") ? "\n" : " "))
      .replace(/<li[^>]*>/gi, "\n- ")
      // Cells stay on the line of their row, however the source is laid out.
      .replace(/(<t[dh][^>]*>)\s/gi, "$1")
      .replace(/\s?<\/t[dh]>\s?/gi, "  ")
      .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|tr|ul|ol|blockquote)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]+);/gi, decodeEntity),
  );
}

export const toSnippet = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 160);
export const firstName = (person?: { name: string; address: string }) =>
  person ? person.name.split(" ")[0] || person.address : "";

const escapeText = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );

export const textToHtml = (text: string) =>
  text
    .trim()
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeText(block).replace(/\n/g, "<br>")}</p>`)
    .join("");

const quoteStarts = [
  // "On Mon, 4 Jan 2027 at 10:00, Maya Chen <maya@x.example> wrote:", also when it wraps
  /\n\s*On [^\n]{5,250}(?:\n[^\n]{0,250}){0,2}wrote:\s*(?:\n|$)/,
  /\n\s*-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}/i,
  /\n\s*From: [^\n]+\n\s*(?:Sent|Date): [^\n]+\n\s*To: /i,
];

/** Drops the earlier conversation that mail programs copy under a reply. */
export function withoutQuotes(text: string) {
  const padded = `\n${text}`;
  const cuts = quoteStarts.flatMap((start) => {
    const at = padded.search(start);
    return at >= 0 ? [at] : [];
  });
  const kept = (cuts.length ? padded.slice(0, Math.min(...cuts)) : padded)
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .trim();
  // A bare forward has nothing above the quote, so the quote is the message.
  return kept || text.trim();
}

export const signatureHtml = (signature: string) =>
  signature.trim() ? `<div data-signature>${textToHtml(signature)}</div>` : "";
