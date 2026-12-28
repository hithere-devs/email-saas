export type MailQuery = {
  text: string;
  from?: string;
  to?: string;
  label?: string;
  before?: Date;
  after?: Date;
  hasAttachment?: boolean;
  unread?: boolean;
  starred?: boolean;
};

const day = /^\d{4}-\d{2}-\d{2}$/;
function parseDay(value: string) {
  if (!day.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Splits "from:maya has:attachment budget" into filters and free text. */
export function parseQuery(input: string): MailQuery {
  const query: MailQuery = { text: "" };
  const words: string[] = [];
  for (const token of input.match(/\w+:"[^"]*"|"[^"]*"|\S+/g) ?? []) {
    const [, key, raw] = token.match(/^(\w+):(.+)$/) ?? [];
    const value = raw?.replace(/^"|"$/g, "") ?? "";
    const date = parseDay(value);
    if (key === "from" && value) query.from = value;
    else if (key === "to" && value) query.to = value;
    else if (key === "label" && value) query.label = value;
    else if (key === "before" && date) query.before = date;
    else if (key === "after" && date) query.after = date;
    else if (key === "has" && value === "attachment") query.hasAttachment = true;
    else if (key === "is" && value === "unread") query.unread = true;
    else if (key === "is" && value === "starred") query.starred = true;
    else words.push(token);
  }
  query.text = words.join(" ");
  return query;
}
