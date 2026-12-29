import { randomBytes } from "node:crypto";
import type { Db } from "../db";
import {
  attachment,
  type Choice,
  file,
  type Lane,
  mailbox,
  message,
  type Person,
  thread,
  tracking,
  trackingEvent,
} from "../db/schema";
import { addSamplePromises } from "../features/sample-promises";
import { addSampleSending } from "../features/sample-sending";
import { htmlToText, toSnippet } from "./html";
import { sampleFile } from "./sample-files";

/*
 * A fictional mailbox for trying the app. Every name, company and address is invented.
 * Lanes, summaries and prepared replies are written ahead, so the sample works with no AI model.
 */

const HOUR = 3_600_000;
const p = (name: string, address: string): Person => ({ name, address });

const maya = p("Maya Chen", "maya@northwind.example");
const omar = p("Omar Haddad", "omar@northwind.example");
const priya = p("Priya Nair", "priya@papercrane.example");
/** The same person, writing from home. */
const priyaAtHome = p("Priya Nair", "priya.nair@homemail.example");
const jonas = p("Jonas Weber", "jonas@weberlegal.example");
const amma = p("Leela Rivera", "leela@rivera.example");
const tomas = p("Tomas Lindqvist", "tomas@fjordworks.example");
const ines = p("Ines Duarte", "ines@fjordworks.example");
const nadia = p("Nadia Rahman", "nadia@kitework.example");

const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const excel = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

type Mail = {
  from?: Person;
  to?: Person[];
  cc?: Person[];
  hoursAgo: number;
  html: string;
  unsubscribe?: boolean;
  files?: [name: string, mimeType: string, size: number][];
  /** Hours ago that each open happened. An empty list means tracked but not opened. */
  opens?: number[];
};
type Conversation = {
  subject: string;
  lane: Lane;
  ask?: string;
  due?: Date;
  summary?: string;
  choices?: Choice[];
  unread?: boolean;
  starred?: boolean;
  labels?: string[];
  status?: "inbox" | "done" | "spam";
  notice?: string;
  noticeUntil?: Date;
  snoozedUntil?: Date;
  mails: Mail[];
};

const paragraphs = (...lines: string[]) => lines.map((line) => `<p>${line}</p>`).join("");

const newsletter = (title: string, color: string, intro: string, items: [string, string][]) => `
<table width="100%" cellpadding="0" cellspacing="0" style="background:#eef0f2"><tr><td align="center" style="padding:24px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;font-family:Georgia,serif;color:#222">
<tr><td style="background:${color};color:#fff;padding:28px 32px;font-size:28px">${title}</td></tr>
<tr><td style="padding:24px 32px;font-size:16px;line-height:1.6">${intro}</td></tr>
${items.map(([h, b]) => `<tr><td style="padding:0 32px 20px"><h3 style="margin:0 0 6px">${h}</h3><div style="line-height:1.6">${b}</div></td></tr>`).join("")}
<tr><td style="padding:16px 32px;font-size:12px;color:#777">You signed up for this newsletter. <a href="https://example.com/unsubscribe">Unsubscribe</a></td></tr>
</table></td></tr></table>`;

function conversations(now: Date): Conversation[] {
  const inDays = (days: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date;
  };
  const day = (date: Date) => date.toLocaleDateString("en-GB", { weekday: "long" });
  const long = (date: Date) =>
    date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const launch = inDays(17, 9);
  const signOff = inDays(1, 17);
  const call = inDays(3, 11);
  const flight = inDays(12, 8);

  return [
    {
      subject: "Q1 launch plan",
      lane: "reply",
      ask: "Approve the $10,500 budget",
      due: signOff,
      unread: true,
      labels: ["Launch"],
      summary: `Maya cut the launch budget from $12,000 to $10,500 after you asked. Legal needs your yes by ${day(signOff)} at 5pm to keep the ${long(launch)} date.`,
      choices: [
        {
          label: "Approve it",
          text: `Hi Maya,\n\nApproved at $10,500, and ${long(launch)} works. Thanks for trimming the ad spend.\n\nPlease go ahead and send it to legal.\n\nSam`,
        },
        {
          label: "Ask for a breakdown",
          text: "Hi Maya,\n\nThis is close. Before I say yes, could you send me the split between ads and partner posts?\n\nI'll answer as soon as I have it.\n\nSam",
        },
        {
          label: "Hold at $10,000",
          text: `Hi Maya,\n\nThanks for moving on this. I can approve $10,000. Is there one more thing we could drop to get there?\n\n${long(launch)} still works.\n\nSam`,
        },
      ],
      mails: [
        {
          from: maya,
          cc: [omar],
          hoursAgo: 30,
          html: paragraphs(
            "Hi Sam,",
            `The launch plan is ready. We're asking for <b>$12,000</b> and aiming for ${long(launch)}.`,
            "Can you confirm both?",
            "Maya",
          ),
          files: [["launch-plan-v3.pdf", "application/pdf", 842_113]],
        },
        {
          to: [maya],
          cc: [omar],
          hoursAgo: 26,
          html: paragraphs("The date works for me.", "Can we trim the ad spend a little?", "Sam"),
        },
        {
          from: maya,
          cc: [omar],
          hoursAgo: 2,
          html: paragraphs(
            "Done. I moved two of the ad weeks to partner posts, which brings us to <b>$10,500</b>.",
            `I need a final yes by <b>${day(signOff)} at 5pm</b> so legal can review it in time.`,
            "Maya",
          ),
        },
      ],
    },
    {
      subject: "Portfolio redesign: first concepts",
      lane: "reply",
      ask: `Pick a time to talk on ${day(call)}`,
      due: call,
      unread: true,
      summary: `Priya sent three directions and prefers the second. She is free ${day(call)} at 11.`,
      choices: [
        {
          label: `Yes to ${day(call)} at 11`,
          text: `Hi Priya,\n\nThank you, these are a great start. ${day(call)} at 11 works for me.\n\nCould you bring a phone version of the second direction?\n\nSam`,
        },
        {
          label: "Suggest another time",
          text: `Hi Priya,\n\nThank you, these are a great start. I can't make ${day(call)} at 11. Would [another time] work for you?\n\nSam`,
        },
      ],
      mails: [
        {
          from: priya,
          hoursAgo: 9,
          html: paragraphs(
            "Hi Sam,",
            "Three directions are attached. My favourite is the second one: it lets the work speak first and keeps the writing close by.",
            `Are you free for a call on ${day(call)} at 11?`,
            "Priya",
          ),
          files: [
            ["concepts.pdf", "application/pdf", 4_821_130],
            ["type-samples.png", "image/png", 612_004],
          ],
        },
      ],
    },
    {
      subject: "Contract renewal, clause 4",
      lane: "reply",
      ask: "Choose 30 or 60 days' notice",
      due: inDays(6, 12),
      labels: ["Legal"],
      summary:
        "Jonas says clause 4 can be 30 or 60 days' notice. He suggests 60, because the supplier took seven weeks to hand over last time.",
      choices: [
        {
          label: "60 days",
          text: "Hi Jonas,\n\nLet's go with 60 days, for the reason you gave.\n\nPlease update clause 4 and send the final copy over for signature.\n\nSam",
        },
        {
          label: "30 days",
          text: "Hi Jonas,\n\nLet's keep it at 30 days. I'd like the flexibility this time.\n\nPlease update clause 4 and send the final copy over for signature.\n\nSam",
        },
      ],
      mails: [
        {
          from: jonas,
          hoursAgo: 27,
          html: paragraphs(
            "Dear Sam,",
            "Clause 4 is the only open point. We can give either 30 or 60 days' notice.",
            "I'd suggest 60. Last time the supplier needed seven weeks to hand everything over.",
            "Which would you prefer?",
            "Kind regards,<br>Jonas",
          ),
          files: [["renewal-draft.docx", word, 96_400]],
        },
      ],
    },
    {
      subject: "Sunday lunch",
      lane: "reply",
      ask: "Say if you're coming and what you'll bring",
      summary: "Lunch is at one on Sunday. Your mother wants to know if you're coming.",
      choices: [
        {
          label: "I'll be there",
          text: "I'll be there at one. I'll bring dessert.\n\nLove,\nSam",
        },
        {
          label: "Can't make it",
          text: "I'm sorry, I can't make it this Sunday. Save me some leftovers? I'll call you in the evening.\n\nLove,\nSam",
        },
      ],
      mails: [
        {
          from: amma,
          hoursAgo: 33,
          html: paragraphs(
            "Lunch at one on Sunday. Your cousins are coming too.",
            "Will you be there? And can you bring something sweet?",
            "Love, Amma",
          ),
        },
      ],
    },
    {
      subject: "Partner post for the launch",
      lane: "waiting",
      ask: "Waiting on Nadia for the draft post",
      choices: [
        {
          label: "Send a nudge",
          text: "Hi Nadia,\n\nJust checking in on the draft post. Is there anything you need from me to finish it?\n\nSam",
        },
      ],
      due: inDays(4, 12),
      labels: ["Launch"],
      summary:
        "Nadia agreed to publish a partner post. You asked for a draft and haven't heard back yet.",
      mails: [
        {
          from: nadia,
          hoursAgo: 98,
          html: paragraphs(
            "We'd love to run a post alongside your launch.",
            "I also put together a list of others you could ask.",
            "Nadia",
          ),
          files: [["partner-list.xlsx", excel, 8_400]],
        },
        {
          to: [nadia],
          hoursAgo: 74,
          opens: [70, 28, 4],
          html: paragraphs(
            "Wonderful, thank you.",
            "Could you send me a draft by the end of the week, so we can line up the wording?",
            "Sam",
          ),
        },
      ],
    },
    {
      subject: "Access to the staging server",
      lane: "waiting",
      ask: "Waiting on Tomas for access",
      summary: "You asked Tomas for staging access three days ago.",
      mails: [
        {
          to: [tomas],
          hoursAgo: 71,
          opens: [],
          html: paragraphs(
            "Hi Tomas,",
            "Could you give me access to the staging server? I'd like to test the import before we talk.",
            "Sam",
          ),
        },
      ],
    },
    {
      subject: "Your trip to Lisbon is booked",
      notice: "Your flight to Lisbon leaves at 08:40 from Terminal 2",
      noticeUntil: flight,
      lane: "read",
      unread: true,
      starred: true,
      labels: ["Travel"],
      summary: `Flight SK 482 leaves ${long(flight)} at 08:40 from Terminal 2. Booking code QX7L2M. One checked bag is included.`,
      mails: [
        {
          from: p("Skyward Air", "bookings@skyward.example"),
          hoursAgo: 5,
          html: `<h2>You're going to Lisbon</h2><table cellpadding="10" style="border-collapse:collapse"><tr><td>Booking code</td><td><b>QX7L2M</b></td></tr><tr><td>Flight</td><td>SK 482, Terminal 2</td></tr><tr><td>Leaves</td><td>${long(flight)}, 08:40</td></tr><tr><td>Arrives</td><td>11:15 local time</td></tr><tr><td>Bags</td><td>One checked bag, 23 kg</td></tr></table><p>Check-in opens 24 hours before you leave.</p>`,
          files: [["boarding-details.pdf", "application/pdf", 201_440]],
        },
      ],
    },
    {
      subject: "Notes from the import workshop",
      lane: "read",
      unread: true,
      summary:
        "The team will import in batches of 500 and keep the old IDs for one release. Ines owns the rollback script.",
      mails: [
        {
          from: ines,
          to: [tomas],
          cc: [],
          hoursAgo: 7,
          html: `${paragraphs("Hi all, here is what we decided:")}<ul><li>Import in batches of 500</li><li>Keep the old IDs for one release</li><li>I'll write the rollback script</li></ul>${paragraphs("Nothing needed from anyone else before next week.", "Ines")}`,
        },
      ],
    },
    {
      subject: "Your December statement is ready",
      lane: "read",
      summary: "The December statement for the account ending 0042 is ready to download.",
      labels: ["Money"],
      mails: [
        {
          from: p("Lumen Bank", "statements@lumenbank.example"),
          hoursAgo: 20,
          html: paragraphs(
            "The December statement for your account ending 0042 is ready.",
            "Sign in to the app to download it.",
          ),
        },
      ],
    },
    {
      subject: "Build failed on main",
      lane: "read",
      summary:
        "The import tests failed on main after 4 minutes. The same test passed on the previous commit.",
      labels: ["Builds"],
      mails: [
        {
          from: p("Codeyard", "notifications@codeyard.example"),
          hoursAgo: 22,
          html: paragraphs(
            "<code>import-tests</code> failed on <b>main</b> after 4m 12s.",
            "1 of 214 tests failed: <code>keeps old ids for one release</code>",
          ),
        },
      ],
    },
    {
      subject: "Local-first is having a moment",
      lane: "rest",
      unread: true,
      summary: "Five teams explain why they moved app data onto the device, and what broke.",
      mails: [
        {
          from: p("The Weekly Build", "hello@weeklybuild.example"),
          hoursAgo: 11,
          unsubscribe: true,
          html: newsletter(
            "The Weekly Build",
            "#1f5f5b",
            "This week, five teams on moving app data onto the device, and what broke along the way.",
            [
              [
                "Sync is the hard part",
                "Every team underestimated conflicts. Three of them now show conflicts to people instead of guessing.",
              ],
              [
                "Speed changes behaviour",
                "When actions take no time, people tidy up more often and in smaller steps.",
              ],
            ],
          ),
        },
      ],
    },
    {
      subject: "Winter sale: 30% off lamps",
      lane: "rest",
      mails: [
        {
          from: p("Halden Home", "news@haldenhome.example"),
          hoursAgo: 25,
          unsubscribe: true,
          html: newsletter("Halden Home", "#8a4b2a", "All lamps are 30% off until Sunday.", [
            ["The Arc lamp", "Now 84 instead of 120."],
          ]),
        },
      ],
    },
    ...(
      [
        ["Five recipes for short days", "Kitchen Letters", "letters@kitchenletters.example", 46],
        ["New talks are online", "Fieldnotes Conf", "team@fieldnotes.example", 53],
        ["Your weekly running summary", "Stride", "updates@stride.example", 70],
        ["What we shipped in December", "Codeyard", "news@codeyard.example", 95],
        ["Spring courses are open", "City Pottery Studio", "hello@citypottery.example", 120],
      ] as const
    ).map(
      ([subject, name, address, hoursAgo]): Conversation => ({
        subject,
        lane: "rest",
        mails: [
          {
            from: p(name, address),
            hoursAgo,
            unsubscribe: true,
            html: newsletter(name, "#3d4f7c", `${subject}. Read the full story on our site.`, []),
          },
        ],
      }),
    ),
    {
      subject: "Renew the domain",
      lane: "reply",
      ask: "Renew rivera.example before it expires",
      due: inDays(20, 12),
      snoozedUntil: inDays(7, 9),
      summary: "The domain expires in under three weeks. Renewal costs $14.",
      mails: [
        {
          from: p("Namely Domains", "renewals@namely.example"),
          hoursAgo: 49,
          html: paragraphs("rivera.example expires soon.", "Renew it for $14 to keep it."),
        },
      ],
    },
    {
      subject: "Photos from the harbour",
      lane: "read",
      status: "done",
      summary: "Priya sent you the photos from the walk, and you want to print two of them.",
      mails: [
        {
          from: priyaAtHome,
          hoursAgo: 640,
          html: paragraphs(
            "Hi Sam, writing from home this time.",
            "The harbour photos came out well. Take any you like!",
            "Priya",
          ),
        },
        {
          to: [priyaAtHome],
          hoursAgo: 633,
          html: paragraphs("These are lovely. I'll print two of them for the studio.", "Sam"),
        },
      ],
    },
    {
      subject: "Autumn numbers",
      lane: "read",
      status: "done",
      labels: ["Money"],
      summary: "Autumn closed 4% over plan. Maya promised a short write-up for the board.",
      mails: [
        {
          from: maya,
          cc: [omar],
          hoursAgo: 1300,
          html: paragraphs(
            "Hi Sam,",
            "Autumn closed 4% over plan, mostly thanks to renewals.",
            "Do you want the long version, or a page for the board?",
            "Maya",
          ),
        },
        {
          to: [maya],
          cc: [omar],
          hoursAgo: 1295,
          opens: [1294],
          html: paragraphs("Great news. One page for the board, please.", "Sam"),
        },
        {
          from: maya,
          cc: [omar],
          hoursAgo: 1270,
          html: paragraphs("Will do. You'll have it on Friday.", "Maya"),
        },
      ],
    },
    {
      subject: "Invoice 1042",
      lane: "read",
      status: "done",
      labels: ["Money"],
      summary: "Paper Crane's first invoice for $1,800. You confirmed payment.",
      mails: [
        {
          from: priya,
          hoursAgo: 210,
          html: paragraphs("Hi Sam, here is the first invoice, for $1,800.", "Priya"),
          files: [["invoice-1042.pdf", "application/pdf", 88_210]],
        },
        {
          to: [priya],
          hoursAgo: 201,
          html: paragraphs("Paid this morning. Thank you!", "Sam"),
        },
      ],
    },
    // Senders who write again and again, for the page where they can be left.
    ...(
      [
        ["Halden Home", "offers@haldenhome.example", "Lamps", [150, 320, 490, 660, 830], true],
        ["The Weekly Build", "hello@weeklybuild.example", "This week", [190, 360, 530], false],
        ["Stride", "news@stride.example", "New shoes", [260, 600], true],
      ] as const
    ).flatMap(([name, address, about, hours, unread]) =>
      hours.map(
        (hoursAgo, i): Conversation => ({
          subject: `${about}, number ${hours.length - i}`,
          lane: "rest",
          status: "done",
          unread,
          mails: [
            {
              from: p(name, address),
              hoursAgo,
              unsubscribe: true,
              html: paragraphs(
                `News from ${name}.`,
                "You signed up for this. Unsubscribe any time.",
              ),
            },
          ],
        }),
      ),
    ),
    {
      subject: "You have won a voucher",
      lane: "read",
      status: "spam",
      mails: [
        {
          from: p("Prize Desk", "win@prize-desk.example"),
          hoursAgo: 14,
          html: paragraphs("Congratulations! Send us your details to receive your voucher today."),
        },
      ],
    },
    {
      subject: "Cheap watches, only today",
      lane: "read",
      status: "spam",
      mails: [
        {
          from: p("Watch Store", "sale@best-watch-deals.example"),
          hoursAgo: 40,
          html: paragraphs("90% off all watches. Click now."),
        },
      ],
    },
  ];
}

/** Creates the sample mailbox for a user and returns its ID. */
export async function createSampleMailbox(
  db: Db,
  userId: string,
  { now = new Date(), another = false }: { now?: Date; another?: boolean } = {},
) {
  const me = p("Sam Rivera", another ? "sam.home@rivera.example" : "sam@rivera.example");
  return db.transaction(async (tx) => {
    const [box] = await tx
      .insert(mailbox)
      .values({
        userId,
        provider: "sample",
        address: me.address,
        name: me.name,
        label: another ? "Home" : "Work",
        color: another ? "sea" : "plum",
      })
      .returning({ id: mailbox.id });
    if (!box) throw new Error("Could not create the sample mailbox.");

    const made: { id: string; subject: string; people: Person[] }[] = [];
    for (const talk of conversations(now)) {
      const mails = talk.mails.map((mail) => ({
        ...mail,
        outgoing: !mail.from,
        from: mail.from ?? me,
        to: mail.to ?? [me],
        text: htmlToText(mail.html),
        sentAt: new Date(now.getTime() - mail.hoursAgo * HOUR),
      }));
      const latest = mails.at(-1);
      if (!latest) continue;
      const others = [...mails].reverse().flatMap((m) => (m.outgoing ? m.to : [m.from]));
      const [created] = await tx
        .insert(thread)
        .values({
          mailboxId: box.id,
          subject: talk.subject,
          snippet: toSnippet(latest.text),
          people: [...new Map(others.map((person) => [person.address, person])).values()],
          messageCount: mails.length,
          lastMessageAt: latest.sentAt,
          hasAttachments: mails.some((m) => m.files?.length),
          hasOutgoing: mails.some((m) => m.outgoing),
          status: talk.status ?? "inbox",
          unread: talk.unread ?? false,
          starred: talk.starred ?? false,
          snoozedUntil: talk.snoozedUntil ?? null,
          labels: talk.labels ?? [],
          lane: talk.lane,
          ask: talk.ask ?? null,
          dueAt: talk.due ?? null,
          summary: talk.summary ?? null,
          choices: talk.choices ?? [],
          preparedAt: now,
          notice: talk.notice ?? null,
          noticeUntil: talk.noticeUntil ?? null,
          noticeState: talk.notice ? ("new" as const) : null,
          sortedBy: "model",
        })
        .returning({ id: thread.id, subject: thread.subject, people: thread.people });
      if (!created) continue;
      made.push(created);
      for (const mail of mails) {
        const [saved] = await tx
          .insert(message)
          .values({
            threadId: created.id,
            subject: talk.subject,
            from: mail.from,
            to: mail.to,
            cc: mail.cc ?? [],
            sentAt: mail.sentAt,
            outgoing: mail.outgoing,
            html: mail.html,
            text: mail.text,
            unsubscribeUrl: mail.unsubscribe ? "https://example.com/unsubscribe" : null,
          })
          .returning({ id: message.id });
        if (saved && mail.opens) {
          const last = mail.opens.at(-1);
          const token = randomBytes(24).toString("base64url");
          await tx.insert(tracking).values({
            token,
            mailboxId: box.id,
            messageId: saved.id,
            sentAt: mail.sentAt,
            opens: mail.opens.length,
            lastOpenedAt: last === undefined ? null : new Date(now.getTime() - last * HOUR),
          });
          if (mail.opens.length)
            await tx.insert(trackingEvent).values(
              [...mail.opens]
                .sort((a, b) => b - a)
                .map((hours) => ({
                  token,
                  kind: "open" as const,
                  at: new Date(now.getTime() - hours * HOUR),
                })),
            );
        }
        if (saved && mail.files?.length) {
          for (const [name, mimeType, size] of mail.files) {
            const data = sampleFile(name);
            const [kept] = data
              ? await tx
                  .insert(file)
                  .values({ userId, name, mimeType, size: data.length, data })
                  .returning({ id: file.id, size: file.size })
              : [];
            await tx.insert(attachment).values({
              messageId: saved.id,
              name,
              mimeType,
              size: kept?.size ?? size,
              fileId: kept?.id ?? null,
            });
          }
        }
      }
    }
    if (!another) {
      await addSampleSending(tx as unknown as Db, userId, box.id, made, now);
      await addSamplePromises(tx as unknown as Db, made, now);
    }
    return box.id;
  });
}
