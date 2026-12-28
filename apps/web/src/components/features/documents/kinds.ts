import type { Features } from "@/lib/trpc";

type Settings = Features["documents"]["settings"];
export type Kind = "pdf" | "excel" | "word" | "slides" | "csv" | "text" | "web" | "mail";

export const kinds: { id: Kind; name: string; endings: string; text: string }[] = [
  { id: "pdf", name: "PDF", endings: "pdf", text: "Contracts, invoices, tickets" },
  { id: "excel", name: "Excel", endings: "xlsx xlsm", text: "Files that end in .xlsx" },
  { id: "word", name: "Word", endings: "docx", text: "Files that end in .docx" },
  { id: "slides", name: "PowerPoint", endings: "pptx", text: "Slides, with what is said to them" },
  { id: "csv", name: "Tables as text", endings: "csv tsv", text: "Files that end in .csv or .tsv" },
  {
    id: "text",
    name: "Plain text",
    endings: "txt md log json yaml yml",
    text: "Notes, logs and data",
  },
  { id: "web", name: "Web pages", endings: "html htm", text: "Saved pages" },
  { id: "mail", name: "Saved emails", endings: "eml", text: "Emails attached to an email" },
];
const types: [RegExp, Kind][] = [
  [/^application\/pdf/, "pdf"],
  [/spreadsheetml\.sheet/, "excel"],
  [/wordprocessingml\.document/, "word"],
  [/presentationml\.presentation/, "slides"],
  [/^text\/(csv|tab-separated-values)/, "csv"],
  [/^text\/html/, "web"],
  [/^message\/rfc822/, "mail"],
];

/** The same rule as on the server, so the button only shows where it works. */
export function kindOf(name: string, mimeType: string): Kind | null {
  const ending = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase();
  return (
    kinds.find((kind) => ending && kind.endings.split(" ").includes(ending))?.id ??
    types.find(([type]) => type.test(mimeType))?.[1] ??
    (!ending && mimeType.startsWith("text/plain") ? "text" : null)
  );
}
export const canLook = (
  file: { name: string; mimeType: string; size: number },
  settings: Settings,
) => {
  const kind = kindOf(file.name, file.mimeType);
  return Boolean(kind && settings[kind] && file.size <= settings.maxMb * 1_000_000);
};
