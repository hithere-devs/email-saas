import type { Person } from "./trpc";

/** What can stand in a saved text and is filled in when it is used. */
export const blanks = [
  ["{first name}", "Their first name"],
  ["{name}", "Their full name"],
  ["{my name}", "Your name"],
  ["{today}", "The date"],
] as const;

const asHtml = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );

/** What is not known becomes a gap, which has to be filled in before the mail can leave. */
export function fillIn(html: string, to: Person | undefined, me: string, now = new Date()) {
  const values: Record<string, string | undefined> = {
    "first name": to?.name.split(" ")[0],
    name: to?.name,
    "my name": me,
    today: now.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }),
  };
  return html.replace(/\{(first name|name|my name|today)\}/gi, (_, blank: string) =>
    asHtml(values[blank.toLowerCase()] || `[${blank.toLowerCase()}]`),
  );
}
