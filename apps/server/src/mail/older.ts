import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { mailbox } from "../db/schema";
import { OLDER } from "../gmail/sync";
import { boxesFor, inView } from "./access";
import { serviceFor } from "./providers";
import { parseQuery } from "./query";

const AT_ONCE = 12;
const LONGEST = 25_000;

/**
 * Only the mail of the last months is kept here. This asks the mail services themselves, brings in
 * what fits best, and says which of them did not answer. Search then finds it like any other mail.
 */
export async function findOlder(
  db: Db,
  userId: string,
  { query, mailboxId }: { query: string; mailboxId?: string },
  connect: typeof serviceFor = serviceFor,
) {
  const wanted = parseQuery(query);
  const shown = await db
    .select({ id: mailbox.id })
    .from(mailbox)
    .where(inView(db, userId, mailboxId, mailbox.id));
  const boxes = (await boxesFor(db, userId)).filter(
    (box) => box.provider !== "sample" && shown.some((s) => s.id === box.id),
  );
  const silent: string[] = [];
  await Promise.all(
    boxes.map(async (box) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const service = await connect(box);
        await Promise.race([
          service?.find(db, box, wanted, AT_ONCE),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("It took too long.")), LONGEST);
          }),
        ]);
      } catch (error) {
        console.error("Older mail could not be looked through:", error);
        silent.push(box.label || box.address);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return { asked: boxes.length, silent };
}

/** Brings in mail from further back, in the background. What is here already stays. */
export async function keepMore(db: Db, box: typeof mailbox.$inferSelect) {
  if (box.provider !== "gmail" || box.syncState === "reconnect") return;
  await db
    .update(mailbox)
    .set({
      syncState: "importing",
      nextSyncAt: null,
      // The inbox was the first thing that came in, so it goes on after that.
      ...(box.syncState === "ready" && { importStage: OLDER, importPageToken: null }),
    })
    .where(eq(mailbox.id, box.id));
}
