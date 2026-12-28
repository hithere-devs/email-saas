import type { Delivery } from "../db/schema";

/*
 * Failure reports. Mail servers write them in a fixed form (RFC 3464) that comes along with the text
 * for people. This reads that form, and falls back to what Gmail writes itself.
 */

export type Report = Omit<Delivery, "at">;

/** The three numbers say what went wrong. The text of the server helps where they are vague. */
export function inWords(status: string, detail: string) {
  const text = detail.toLowerCase();
  if (
    /^\d\.1\.[1236]|^5\.1\.0/.test(status) ||
    /does(n't| not) exist|no such (user|address)|user unknown|address not found|unknown user|recipient.*not found|invalid (recipient|mailbox)/.test(
      text,
    )
  )
    return "This address does not exist";
  if (
    /^\d\.2\.2/.test(status) ||
    /over ?quota|mailbox (is )?full|out of storage|inbox is full/.test(text)
  )
    return "Their mailbox is full";
  if (/^\d\.2\.1/.test(status) || /(disabled|inactive|suspended)/.test(text))
    return "Their mailbox is switched off";
  if (
    /^\d\.(1\.2|4\.[1346])/.test(status) ||
    /domain.*(not found|couldn't be found|does not exist)|dns error|host.*not found/.test(text)
  )
    return "Their mail server could not be found";
  if (/^\d\.3\.4/.test(status) || /too (large|big)|size limit|exceeds/.test(text))
    return "The email was too large for them";
  if (
    /^\d\.7\./.test(status) ||
    /spam|blocked|blacklist|policy|reputation|unsolicited|rejected/.test(text)
  )
    return "Their mail server refused it, possibly as spam";
  return "Their mail server refused it";
}

const cleanAddress = (text: string) =>
  text
    .replace(/^\s*(rfc822|utf-8|unknown)\s*;/i, "")
    .match(/[^\s<>,;"]+@[^\s<>,;"]+/)?.[0]
    ?.toLowerCase() ?? null;

/** `fields` is the machine part, `text` the part for people, `named` Gmail's own header. */
export function readReport({
  fields,
  text,
  named,
}: {
  fields: string;
  text: string;
  named: string;
}): Report[] {
  const found = new Map<string, Report>();
  // Lines that go on start with a space.
  const lines = fields
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]+/g, " ")
    .split("\n");
  let current: Record<string, string> = {};
  const finish = () => {
    const address = cleanAddress(current["original-recipient"] ?? current["final-recipient"] ?? "");
    const action = (current.action ?? "").toLowerCase().trim();
    if (address && (action === "failed" || action === "delayed"))
      found.set(address, {
        address,
        state: action,
        reason:
          action === "delayed"
            ? "Their mail server does not answer yet. It is being tried again"
            : inWords((current.status ?? "").trim(), current["diagnostic-code"] ?? text),
      });
    current = {};
  };
  for (const line of lines) {
    const [, name, value] = line.match(/^([\w-]+)\s*:\s*(.*)$/) ?? [];
    if (!name) continue;
    const key = name.toLowerCase();
    // Each person has a block of their own.
    if (key in current) finish();
    current[key] = value ?? "";
  }
  finish();
  if (!found.size && /delay|temporar|will (retry|try|be retried)/i.test(text) === false)
    for (const part of named.split(",")) {
      const address = cleanAddress(part);
      if (address) found.set(address, { address, state: "failed", reason: inWords("", text) });
    }
  return [...found.values()];
}
