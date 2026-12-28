/** What can be read. The settings have a switch for each. */
export const documentKinds = [
  "pdf",
  "excel",
  "word",
  "slides",
  "csv",
  "text",
  "web",
  "mail",
] as const;
export type DocumentKind = (typeof documentKinds)[number];

const endings: Record<DocumentKind, string[]> = {
  pdf: ["pdf"],
  excel: ["xlsx", "xlsm"],
  word: ["docx"],
  slides: ["pptx"],
  csv: ["csv", "tsv"],
  text: ["txt", "md", "log", "json", "yaml", "yml"],
  web: ["html", "htm"],
  mail: ["eml"],
};
const types: Record<string, DocumentKind> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "word",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "slides",
  "text/csv": "csv",
  "text/tab-separated-values": "csv",
  "text/plain": "text",
  "text/markdown": "text",
  "application/json": "text",
  "text/html": "web",
  "message/rfc822": "mail",
};

/** Goes by the ending first, because mail programs often send a vague type along. */
export function kindOf(name: string, mimeType: string): DocumentKind | null {
  const ending = name.toLowerCase().match(/\.([a-z0-9]{1,5})$/)?.[1];
  const byName = documentKinds.find((kind) => ending && endings[kind].includes(ending));
  if (byName) return byName;
  // Another ending that is known to be something else is not overruled by the type.
  const type = types[mimeType.toLowerCase().split(";")[0]?.trim() ?? ""] ?? null;
  return ending && type === "text" ? null : type;
}

/** The same question for the database: names and types that belong to some kinds. */
export const matching = (kinds: DocumentKind[]) => ({
  name: `\\.(${kinds.flatMap((kind) => endings[kind]).join("|")})$`,
  types: Object.keys(types).filter(
    (type) => type !== "text/plain" && kinds.includes(types[type] as DocumentKind),
  ),
});
