/** Models write [3], [1, 4] and sometimes [6-12]. Splits text into words and the numbers cited. */
const cited = /\s*\[(\d+(?:\s*[-,\u2013]\s*\d+)*)\]/g;

export type Cited = { at: number; text: string } | { at: number; numbers: number[] };

export function splitCitations(text: string) {
  const parts: Cited[] = [];
  let at = 0;
  for (const match of text.matchAll(cited)) {
    if (match.index > at) parts.push({ at, text: text.slice(at, match.index) });
    const numbers = (match[1] ?? "").split(",").flatMap((piece) => {
      const [first = 0, last = first] = piece.split(/[-\u2013]/).map(Number);
      const length = Math.min(Math.max(last - first + 1, 1), 50);
      return Array.from({ length }, (_, i) => first + i);
    });
    parts.push({ at: match.index, numbers });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ at, text: text.slice(at) });
  return parts;
}
