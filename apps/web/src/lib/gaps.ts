/** Words the AI could not know are left as [a gap]. Numbers like [1] are citations. */
const gap = /\[(?!\d+\])[^[\]\n]{1,120}\]/;

export function findGap(text: string) {
  const match = gap.exec(text);
  return match && { start: match.index, end: match.index + match[0].length, text: match[0] };
}

/** Splits text so gaps can be marked. */
export function splitGaps(text: string) {
  const parts: { text: string; at: number; gap: boolean }[] = [];
  let at = 0;
  for (;;) {
    const next = findGap(text.slice(at));
    if (!next) break;
    if (next.start) parts.push({ text: text.slice(at, at + next.start), at, gap: false });
    parts.push({ text: next.text, at: at + next.start, gap: true });
    at += next.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), at, gap: false });
  return parts;
}
