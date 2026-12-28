import { textToHtml } from "./clean-html";

/** How a signature looks inside a letter: an empty line, then its own lines. */
const block = (signature: string) => (signature.trim() ? `<p></p>${textToHtml(signature)}` : "");

export const withSignature = (html: string, signature: string) =>
  signature.trim() ? `${html || "<p></p>"}${block(signature)}` : html;

/** Another sender has another signature. One the person has edited is theirs and stays. */
export function swapSignature(html: string, from: string, to: string) {
  const old = block(from);
  if (old && !html.endsWith(old)) return html;
  const body = old ? html.slice(0, -old.length) : html;
  return to.trim() ? `${body || "<p></p>"}${block(to)}` : body;
}

const words = (html: string) =>
  html
    .replace(/<br\s*\/?>|<\/p>|<\/li>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Nothing has been written yet. A signature that was put there does not count. */
export const isUnwritten = (html: string, signature: string) =>
  !words(html) || words(html) === words(textToHtml(signature));
