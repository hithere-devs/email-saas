import { makeExcel, makePdf, makeWord } from "../features/documents/write";

/* Real files for the sample mailbox, so there is something to open. All of it is invented. */

const filler = (topic: string) => [
  `${topic}, in more detail.`,
  "Each step has one person who owns it and one day when it is done.",
  "Anything that slips by more than two days is raised with the group.",
];

const partners = [
  ["Nadia Rahman", "nadia@kitework.example", "Kitework", "Design tools", "Partner post", "Agreed"],
  ["Elio Marsh", "elio@harborlabs.example", "Harbor Labs", "Research", "Joint webinar", "Open"],
  ["Tess Okoro", "tess@fieldloop.example", "Fieldloop", "Surveys", "Newsletter swap", "Open"],
  ["Ravi Menon", "ravi@papertrail.example", "Papertrail", "Documents", "Partner post", "Open"],
  ["Hanna Vos", "hanna@brightdesk.example", "Brightdesk", "Support", "Case study", "Declined"],
  ["Luis Prado", "luis@tidepool.example", "Tidepool", "Analytics", "Partner post", "Open"],
];

const builders = {
  "launch-plan-v3.pdf": () =>
    makePdf([
      [
        "Q1 launch plan, version 3",
        "Prepared by Maya Chen for Sam Rivera",
        "",
        "Budget",
        "Ads, four weeks                         $6,200",
        "Partner posts, three                    $2,700",
        "Design and photography                  $1,900",
        "Reserve                                 $1,200",
        "Total                                  $12,000",
        "",
        "The budget needs approval before legal can review the partner contracts.",
      ],
      [
        "Timeline",
        "Week 1: final wording and pictures",
        "Week 2: legal review of the partner contracts",
        "Week 3: partner posts go out, starting with Kitework",
        "Week 4: launch day, with support covered from 8am to 8pm",
        "",
        ...filler("Timeline"),
      ],
      [
        "Risks",
        "The supplier contract is still open. Clause 4 decides how fast we could switch.",
        "If the reserve is cut, a second round of photography is not possible.",
        "",
        ...filler("Risks"),
      ],
    ]),
  "renewal-draft.docx": () =>
    makeWord(
      [
        "Service agreement, renewal draft",
        "Between Rivera Studio and Northline Hosting, prepared by Weber Legal.",
        "1. Services. Northline keeps the hosting and backups as agreed in the current contract.",
        "2. Price. The monthly price stays at $480 for the first twelve months. After that it may rise by at most 3 percent a year.",
        "3. Term. The renewal runs for twenty-four months.",
        "4. Notice. Either side may end this agreement with [30 or 60] days' notice in writing.",
        "5. Handover. On ending, Northline hands over all data within ten working days, in a common format.",
        "Open points are marked with square brackets.",
      ],
      [
        ["Milestone", "Day"],
        ["Comments back", "Friday"],
        ["Final copy", "The Wednesday after"],
        ["Signature", "End of the month"],
      ],
    ),
  "invoice-1042.pdf": () =>
    makePdf([
      [
        "Invoice 1042",
        "Paper Crane Studio, Priya Nair",
        "For Rivera Studio, Sam Rivera",
        "",
        "Portfolio redesign, first part          $1,800",
        "Payment within 14 days",
      ],
    ]),
  "concepts.pdf": () =>
    makePdf([
      [
        "Portfolio redesign",
        "Three directions by Paper Crane",
        "",
        "Look at each one on a phone as well.",
      ],
      [
        "Direction one: the wall",
        "Every project at once, in a tight grid.",
        "Good for browsing, less good for reading.",
      ],
      [
        "Direction two: one at a time",
        "One project fills the screen, with two lines of text.",
        "Our favourite: the work speaks first and the writing is close by.",
      ],
      [
        "Direction three: the notebook",
        "Projects between notes and dates, newest first.",
        "Warm and personal, and the most work to keep up.",
      ],
    ]),
  "boarding-details.pdf": () =>
    makePdf([
      [
        "Skyward Air, flight SK 482",
        "Booking code QX7L2M",
        "Leaves 08:40 from Terminal 2",
        "Seat 14C, group 3",
        "One checked bag, 23 kg",
      ],
    ]),
  "partner-list.xlsx": () =>
    makeExcel([
      {
        name: "Partners",
        rows: [["Name", "Email", "Company", "Field", "Idea", "Status"], ...partners],
      },
      {
        name: "Costs",
        rows: [
          ["Item", "Posts", "Price each", "Total"],
          ["Partner post", "3", "900", "2700"],
          ["Webinar", "1", "650", "650"],
          ["Newsletter swap", "2", "0", "0"],
        ],
      },
    ]),
} satisfies Record<string, () => Buffer>;

export const sampleFile = (name: string): Buffer | null =>
  name in builders ? builders[name as keyof typeof builders]() : null;
