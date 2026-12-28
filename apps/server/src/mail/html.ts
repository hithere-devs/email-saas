const entities: Record<string, string> = {
  "&nbsp;": " ",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&amp;": "&",
};

/** Readable plain text for search, previews and AI. Never used for display as HTML. */
export function htmlToText(html: string) {
  return html
    .replace(/<(style|script|head|title)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|tr|ul|ol|blockquote)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(nbsp|lt|gt|quot|#39|amp);/g, (match) => entities[match] ?? match)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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
