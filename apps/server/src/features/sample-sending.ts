import type { Db } from "../db";
import { followUp, followUpMail, neverWrite, senderCheck, type thread } from "../db/schema";
import { listPlans } from "./followups/plans";

type Thread = Pick<typeof thread.$inferSelect, "id" | "subject" | "people">;
const HOUR = 3_600_000;

/** Something to look at in the sample mailbox. It shows once the features are turned on. */
export async function addSampleSending(
  db: Db,
  userId: string,
  mailboxId: string,
  threads: Thread[],
  now: Date,
) {
  const plans = await listPlans(db, userId);
  const plan = (name: string) => plans.find((p) => p.name === name) ?? plans[0];
  const about = (subject: string) => threads.find((t) => t.subject === subject);
  const start = async (
    subject: string,
    planName: string,
    hoursAgo: number,
    rest: Partial<typeof followUp.$inferInsert>,
    mails: { step: number; text: string; state: "ready" | "sent"; hoursAgo: number }[] = [],
  ) => {
    const found = about(subject);
    const chosen = plan(planName);
    if (!found || !chosen) return;
    const startedAt = new Date(now.getTime() - hoursAgo * HOUR);
    const [run] = await db
      .insert(followUp)
      .values({
        userId,
        mailboxId,
        threadId: found.id,
        threadIds: [found.id],
        planId: chosen.id,
        planName: chosen.name,
        steps: chosen.steps,
        mode: "ask",
        addresses: found.people.map((p) => p.address),
        startedAt,
        lastSentAt: startedAt,
        createdAt: startedAt,
        ...rest,
      })
      .returning({ id: followUp.id });
    if (run && mails.length)
      await db.insert(followUpMail).values(
        mails.map(({ hoursAgo, ...mail }) => ({
          ...mail,
          followUpId: run.id,
          subject: `Re: ${subject}`,
          at: new Date(now.getTime() - hoursAgo * HOUR),
        })),
      );
  };
  await start(
    "Partner post for the launch",
    "Gentle nudge",
    74,
    { state: "asking", dueAt: new Date(now.getTime() - 2 * HOUR) },
    [
      {
        step: 0,
        state: "ready",
        hoursAgo: 2,
        text: "Hi Nadia,\n\nI'm putting the launch plan together and would love to fit your post in. Do you have a first draft I could look at, even a rough one?\n\nSam",
      },
    ],
  );
  await start("Access to the staging server", "Something is due", 71, {
    step: 0,
    dueAt: new Date(now.getTime() + 21 * HOUR),
  });
  await start(
    "Q1 launch plan",
    "Gentle nudge",
    150,
    {
      step: 1,
      sent: 1,
      state: "finished",
      result: "answered",
      finishedAt: new Date(now.getTime() - 30 * HOUR),
    },
    [
      {
        step: 0,
        state: "sent",
        hoursAgo: 78,
        text: "Hi Maya,\n\nJust checking in on the plan. Is there anything you need from me?\n\nSam",
      },
    ],
  );

  await db
    .insert(senderCheck)
    .values({
      mailboxId,
      domain: "rivera.example",
      checkedAt: new Date(now.getTime() - 3 * HOUR),
      checks: [
        { name: "spf", state: "good", text: "Google Workspace may send for you." },
        { name: "dkim", state: "good", text: "There is a key that your mail is signed with." },
        {
          name: "dmarc",
          state: "bad",
          text: "Nothing tells mail services what to do with mail that pretends to be from you. Gmail and Yahoo want this from everyone who writes to many people.",
          record: {
            type: "TXT",
            name: "_dmarc.rivera.example",
            value: "v=DMARC1; p=none; rua=mailto:sam@rivera.example",
          },
        },
        { name: "mx", state: "good", text: "Answers to your mail can arrive." },
      ],
    })
    .onConflictDoNothing();
  await db
    .insert(neverWrite)
    .values([
      {
        userId,
        address: "press@oldpaper.example",
        why: "failed",
        note: "This address does not exist",
        createdAt: new Date(now.getTime() - 200 * HOUR),
      },
      { userId, address: "li@brightlane.example", why: "opted_out" },
    ])
    .onConflictDoNothing();
}
