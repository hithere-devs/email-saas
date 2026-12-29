import DOMPurify, { type Config } from "dompurify";

const plainTags =
  "p br div span a b strong i em u s ul ol li blockquote code pre h1 h2 h3 h4 hr table tbody thead tr td th".split(
    " ",
  );

/** Mail with its own colours or layout keeps them. Everything else follows the app's style. */
export const isDesigned = (html: string) => /<style|bgcolor|background|<img/i.test(html);

const safeLink = /^(https?:|mailto:)/i;
function clean(html: string, config: Config) {
  const body = DOMPurify.sanitize(html, { ...config, RETURN_DOM: true }) as HTMLElement;
  for (const link of body.querySelectorAll("a")) {
    if (!safeLink.test(link.getAttribute("href") ?? "")) link.removeAttribute("href");
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
  }
  return body.innerHTML;
}

/** Bare structure only: no styles, classes, images or scripts. Safe inside the page. */
export const cleanPlain = (html: string) =>
  clean(html, { ALLOWED_TAGS: plainTags, ALLOWED_ATTR: ["href", "colspan", "rowspan"] });

const remoteImage =
  /<img[^>]+src\s*=\s*["']?https?:|url\(\s*["']?https?:|background\s*=\s*["']?https?:/i;
export const hasRemoteImages = (html: string) => remoteImage.test(html);

/** A whole document for a sandboxed frame. The policy blocks scripts and, by default, remote images. */
export function framedDocument(html: string, showImages: boolean) {
  const body = clean(html, {
    ADD_TAGS: ["style"],
    FORBID_TAGS: ["form", "input", "button", "textarea", "select", "iframe", "object", "embed"],
  });
  // Pictures that came with the message are served from here and tell the sender nothing.
  const own = `${window.location.origin}/api/attachments/`;
  const images = showImages ? `https: data: ${own}` : `data: ${own}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src ${images}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>html{color-scheme:light;-webkit-text-size-adjust:100%}body{margin:0;background:#fff;color:#1b1b1b;font:15px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${body}</body></html>`;
}

const escapeText = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );

/** Turns AI or prepared plain text into editor paragraphs. */
export const textToHtml = (text: string) =>
  text
    .trim()
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeText(block).replace(/\n/g, "<br>")}</p>`)
    .join("");
