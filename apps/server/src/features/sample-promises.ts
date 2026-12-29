import type { Db } from "../db";
import { promise, promiseRead, type thread } from "../db/schema";

type Thread = Pick<typeof thread.$inferSelect, "id" | "subject" | "people">;
const HOUR = 3_600_000;

/** Promises in the sample mailbox. They show once that feature is turned on. */
export async function addSamplePromises(db: Db, threads: Thread[], now: Date) {
  const rows = (
    [
      [
        "Q1 launch plan",
        true,
        "Send the final ad numbers",
        "I'll send you the final ad numbers",
        26,
        30,
      ],
      [
        "Contract renewal, clause 4",
        true,
        "Tell Jonas about the notice period",
        "I'll let you know about the notice period",
        60,
        null,
      ],
      [
        "Partner post for the launch",
        false,
        "Send the draft post",
        "You'll have the draft by the weekend",
        72,
        -10,
      ],
      [
        "Portfolio redesign: first concepts",
        false,
        "Send the second round of concepts",
        "I will send round two after our call",
        30,
        96,
      ],
    ] as const
  ).flatMap(([subject, mine, what, quote, hoursAgo, dueIn]) => {
    const found = threads.find((t) => t.subject === subject);
    const [person] = found?.people ?? [];
    return found && person
      ? [
          {
            threadId: found.id,
            mine,
            name: person.name,
            address: person.address,
            what,
            quote,
            saidAt: new Date(now.getTime() - hoursAgo * HOUR),
            dueAt: dueIn === null ? null : new Date(now.getTime() + dueIn * HOUR),
          },
        ]
      : [];
  });
  if (rows.length) await db.insert(promise).values(rows);
  // Written ahead, so nothing reads these again and finds something else.
  if (threads.length)
    await db.insert(promiseRead).values(threads.map((t) => ({ threadId: t.id, readTo: now })));
}
