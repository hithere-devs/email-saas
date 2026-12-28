import { and, eq, inArray, like, or } from "drizzle-orm";
import { type Context, short, ToolProblem } from "../../agent/tool";
import { findMailFile } from "../../agent/tools/mail";
import { file, outgoing } from "../../db/schema";
import { ownedBy } from "../../mail/access";
import { type FileInfo, listFiles, saveFile } from "../../mail/files";
import { saveDraft, TooLarge } from "../../mail/outbox";
import { fetchFromMail } from "./documents";

const refs = (list: string[]) =>
  list.map((r) => r.replace(/[^\w-]/g, "")).filter((r) => r.length >= 8);

/** Puts files on drafts. A file from mail is copied first, because sent mail keeps its own. */
export async function attachFiles(c: Context, draftRefs: string[], fileRefs: string[]) {
  const wanted = refs(draftRefs);
  const drafts = wanted.length
    ? await c.db
        .select()
        .from(outgoing)
        .where(
          and(
            ownedBy(c.db, c.userId, outgoing.mailboxId),
            inArray(outgoing.status, ["draft", "failed"]),
            or(...wanted.map((ref) => like(outgoing.id, `${ref}%`))),
          ),
        )
    : [];
  if (!drafts.length) throw new ToolProblem("There are no drafts with those IDs.");
  const files: FileInfo[] = [];
  for (const ref of refs(fileRefs)) {
    const [own] = await c.db
      .select({ id: file.id })
      .from(file)
      .where(and(eq(file.userId, c.userId), like(file.id, `${ref}%`)))
      .limit(1);
    if (own) {
      files.push(...(await listFiles(c.db, c.userId, [own.id])));
      continue;
    }
    const inMail = await findMailFile(c, ref);
    const contents = inMail && (await fetchFromMail(c.db, c.userId, { attachmentId: inMail }));
    if (!contents) throw new ToolProblem(`There is no file ${ref}.`);
    files.push(await saveFile(c.db, c.userId, { ...contents, data: Buffer.from(contents.data) }));
  }
  if (!files.length) throw new ToolProblem("There are no files with those IDs.");
  for (const draft of drafts) {
    const {
      taskId: _,
      status: __,
      sendAt: ___,
      claimedAt: ____,
      error,
      updatedAt,
      ...kept
    } = draft;
    const fileIds = [...new Set([...draft.fileIds, ...files.map((f) => f.id)])];
    await saveDraft(c.db, c.userId, { ...kept, fileIds }).catch((problem) => {
      if (problem instanceof TooLarge) throw new ToolProblem(problem.message);
      throw problem;
    });
  }
  return `Attached ${files.map((f) => `"${f.name}" (${short(f.id)})`).join(", ")} to ${drafts.length} draft${drafts.length === 1 ? "" : "s"}.`;
}
