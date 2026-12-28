/*
 * A small reader for the XML inside Office files. It only walks through tags and text. It knows no
 * document types, own entities or outside files, so a file cannot use those to do harm.
 */

export type Attributes = Record<string, string>;
export type Handler = {
  open?: (name: string, attributes: Attributes) => void;
  close?: (name: string) => void;
  text?: (text: string) => void;
};

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const decode = (text: string) =>
  text.includes("&")
    ? text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (whole, name: string) => {
        if (!name.startsWith("#")) return named[name] ?? whole;
        const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code > 0 && code < 0x110000 && !(code >= 0xd800 && code < 0xe000)
          ? String.fromCodePoint(code)
          : "";
      })
    : text;

/** "w:t" and "t" are the same thing to us, whatever short name a program picked. */
const plain = (name: string) => name.slice(name.indexOf(":") + 1);

function attributesOf(text: string): Attributes {
  const found: Attributes = {};
  // The full name stays too, because "id" and "r:id" differ.
  for (const [, name = "", double, single] of text.matchAll(
    /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
  ))
    found[name] = decode(double ?? single ?? "");
  return found;
}

export function walk(xml: string, { open, close, text }: Handler) {
  let at = 0;
  while (at < xml.length) {
    const start = xml.indexOf("<", at);
    if (start < 0) break;
    if (start > at) text?.(decode(xml.slice(at, start)));
    if (xml.startsWith("<!--", start)) {
      const end = xml.indexOf("-->", start + 4);
      at = end < 0 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", start)) {
      const end = xml.indexOf("]]>", start + 9);
      text?.(xml.slice(start + 9, end < 0 ? xml.length : end));
      at = end < 0 ? xml.length : end + 3;
      continue;
    }
    const end = xml.indexOf(">", start);
    if (end < 0) break;
    at = end + 1;
    const first = xml[start + 1];
    if (first === "?" || first === "!") continue;
    if (first === "/") {
      close?.(plain(xml.slice(start + 2, end).trim()));
      continue;
    }
    const empty = xml[end - 1] === "/";
    const inside = xml.slice(start + 1, empty ? end - 1 : end);
    const space = inside.search(/\s/);
    const name = plain(space < 0 ? inside : inside.slice(0, space));
    open?.(name, space < 0 ? {} : attributesOf(inside.slice(space)));
    if (empty) close?.(name);
  }
}
