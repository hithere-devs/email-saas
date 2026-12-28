import { desc, eq } from "drizzle-orm";
import type { Db } from "../db";
import { mailbox, message, thread } from "../db/schema";
import { type IncomingMail, receiveMail } from "./receive";

const p = (...lines: string[]) => lines.map((line) => `<p>${line}</p>`).join("");

/** Unread, unsorted mail, so people can watch autopilot deal with it. All of it is invented. */
function bank(now: Date): Omit<IncomingMail, "to">[] {
  const day = (days: number) =>
    new Date(now.getTime() + days * 86_400_000).toLocaleDateString("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
  return [
    {
      subject: "Two dates for the team dinner",
      from: { name: "Ines Duarte", address: "ines@fjordworks.example" },
      html: p(
        "Hi Sam,",
        `I can book the long table for either ${day(9)} or ${day(16)}. Both at 7pm.`,
        `The restaurant wants to know by ${day(3)}. Which one suits you?`,
        "Ines",
      ),
    },
    {
      subject: "Your order is on its way",
      from: { name: "Halden Home", address: "orders@haldenhome.example" },
      html: p(
        "Order 55120 has shipped.",
        `One Arc lamp, $84. It should arrive on ${day(4)}.`,
        "You don't need to be home. We'll leave it with a neighbour if you're out.",
      ),
    },
    {
      subject: "Speaking at Fieldnotes in May",
      from: { name: "Ruth Okafor", address: "ruth@fieldnotes.example" },
      html: p(
        "Dear Sam,",
        "We'd love to have you speak at Fieldnotes on 14 May. It's a 30 minute talk, and we cover travel and two nights' hotel.",
        `Would you like to join us? If you can tell me by ${day(10)}, I can still get you on the printed programme.`,
        "Warmly,<br>Ruth",
      ),
    },
    {
      subject: "Small teams, fast databases",
      from: { name: "The Weekly Build", address: "hello@weeklybuild.example" },
      unsubscribeUrl: "https://example.com/unsubscribe",
      html: p(
        "This week: how three small teams cut their slowest query from seconds to milliseconds, and the one index they all missed.",
        "Read it on our site. You signed up for this newsletter.",
      ),
    },
    {
      subject: "Invoice 1057",
      from: { name: "Priya Nair", address: "priya@papercrane.example" },
      html: p(
        "Hi Sam,",
        `Here is the second invoice, for $2,400. It's due on ${day(14)}.`,
        "Could you confirm you've received it?",
        "Priya",
      ),
      attachments: [{ name: "invoice-1057.pdf", mimeType: "application/pdf", size: 91_044 }],
    },
    {
      subject: "Import tests are green again",
      from: { name: "Codeyard", address: "notifications@codeyard.example" },
      html: p(
        "<code>import-tests</code> passed on <b>main</b> after 4m 02s. 214 of 214 tests passed.",
      ),
    },
  ];
}

/** Delivers the next made-up email that has not arrived yet, starting over once all have. */
export async function receiveSample(
  db: Db,
  userId: string,
  { now = new Date(), mailboxId }: { now?: Date; mailboxId?: string } = {},
) {
  const [box] = (await db.select().from(mailbox).where(eq(mailbox.userId, userId))).filter(
    (found) => found.provider === "sample" && (!mailboxId || found.id === mailboxId),
  );
  if (!box) return null;
  const have = await db
    .select({ subject: message.subject })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .where(eq(thread.mailboxId, box.id))
    .orderBy(desc(message.sentAt));
  const mails = bank(now);
  const next = mails.find((mail) => !have.some((h) => h.subject === mail.subject)) ?? mails[0];
  if (!next) return null;
  const threadId = await receiveMail(db, box.id, {
    ...next,
    sentAt: now,
    to: [{ name: box.name, address: box.address }],
  });
  return { threadId, subject: next.subject };
}
