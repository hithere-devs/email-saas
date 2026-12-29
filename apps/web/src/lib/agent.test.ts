import { describe, expect, it } from "vitest";
import {
  approvalOf,
  blocksOf,
  isRemark,
  noteOf,
  paragraphsOf,
  piecesOf,
  readAnswer,
  span,
  toCsv,
  unknownIn,
  workSummary,
} from "./agent";
import type { Call, TaskEvent } from "./trpc";

const call = (tool: string, label = "", more: Partial<Call> = {}): Call => ({
  id: crypto.randomUUID(),
  tool,
  label,
  state: "done",
  preview: null,
  progress: null,
  output: null,
  ...more,
});
let id = 0;
const event = (c: Call | null, kind: TaskEvent["kind"] = "call", text = ""): TaskEvent =>
  ({ id: ++id, kind, text, files: [], call: c, createdAt: new Date() }) as TaskEvent;

describe("what an approval shows", () => {
  it("reads the emails, with their times", () => {
    const shown = approvalOf({
      tool: "send_drafts",
      preview: {
        emails: [
          {
            id: "a",
            to: [{ name: "Pat", address: "pat@x.example" }],
            subject: "Hi",
            text: "Hi",
            sendAt: "2027-01-04T09:00:00.000Z",
          },
        ],
        strangers: ["Pat@X.example"],
      },
    });
    expect(shown).toMatchObject({ kind: "send", strangers: ["pat@x.example"], twice: [] });
    expect(shown.kind === "send" && shown.emails[0]?.sendAt?.getUTCHours()).toBe(9);
    expect(shown.kind === "send" && shown.emails[0]?.cc).toEqual([]);
  });

  it("never breaks on data that is not what it should be", () => {
    for (const preview of [null, undefined, "text", 4, [], { emails: "no", options: [1, null] }])
      for (const tool of [
        "send_drafts",
        "make_tool",
        "make_rule",
        "ask_person",
        "file_mail",
        "x__y",
      ])
        expect(() => approvalOf({ tool, preview })).not.toThrow();
  });

  it("shows the tools of a service by name, with everything they get", () => {
    expect(
      approvalOf({
        tool: "crm__add_note",
        preview: { service: "crm", tool: "add_note", input: { text: "Hi" } },
      }),
    ).toEqual({ kind: "other", service: "crm", tool: "add note", input: { text: "Hi" } });
  });
});

it("puts quiet work together and keeps decisions apart", () => {
  const blocks = blocksOf([
    event(null, "person", "Do it"),
    event(call("plan")),
    event(call("search_mail")),
    event(call("read_mail")),
    event(call("send_drafts", "", { preview: { emails: [] } })),
    event(call("search_mail")),
    event(call("ask_person", "Which?", { state: "waiting", preview: {} })),
  ]);
  expect(blocks.map((b) => b.kind)).toEqual(["person", "work", "decided", "work", "asking"]);
  expect(blocks[1]?.kind === "work" && blocks[1].calls.length).toBe(2);
});

it("sums up work in one sentence", () => {
  expect(
    workSummary([
      call("search_mail"),
      call("search_mail"),
      call("search_mail"),
      call("read_mail", "Reading 3 conversations"),
      call("read_mail", "Reading 2 conversations"),
      call("write_drafts", "Writing a reply"),
      call("crm__find"),
    ]),
  ).toBe("Searched mail 3 times, read 5 conversations, wrote 1 draft and used crm");
});

it("finds mail, links and emphasis in an answer", () => {
  expect(piecesOf("Jonas wants **60 days** [mail:1a2b3c4d]. See https://a.example/x.")).toEqual([
    { at: 0, text: "Jonas wants " },
    { at: 12, text: "60 days", look: "bold" },
    { at: 24, ref: "1a2b3c4d" },
    { at: 39, text: ". See " },
    { at: 45, url: "https://a.example/x" },
    { at: 64, text: "." },
  ]);
});

it("offers a file it made", () => {
  const id = "0b9f3c1e";
  expect(piecesOf(`Ready: [file:${id}]`)).toEqual([
    { at: 0, text: "Ready: " },
    { at: 7, file: id },
  ]);
});

it("leaves out codes that mean nothing to a person", () => {
  expect(paragraphsOf("The nudge [draft:c5f28890] is ready [mail:1a2b3c4d].")[0]?.lines).toEqual([
    "The nudge is ready [mail:1a2b3c4d].",
  ]);
});

it("keeps lists as lists", () => {
  expect(paragraphsOf("Two things:\n- one\n- two\n\n1. first\n2. second\n\nDone.")).toEqual([
    { at: 0, kind: "text", lines: ["Two things:"] },
    { at: 12, kind: "bullets", lines: ["one", "two"] },
    { at: 25, kind: "numbers", lines: ["first", "second"] },
    { at: 45, kind: "text", lines: ["Done."] },
  ]);
});

it("knows when the first and the last email leaves", () => {
  const at = (h: number) => ({ sendAt: new Date(Date.UTC(2027, 0, 4, h)) });
  expect(span([at(12), at(9), { sendAt: null }, at(15)])).toEqual({
    first: at(9).sendAt,
    last: at(15).sendAt,
  });
  expect(span([{ sendAt: null }])).toBeNull();
});

describe("typed answers to a question for permission", () => {
  it("takes only a plain yes as a yes", () => {
    for (const words of ["yes", "Yes!", " ok ", "y", "Send them."])
      expect(readAnswer(words)).toEqual({ yes: true });
    for (const words of ["yes, but leave out Pat", "send it tomorrow", "yes to the first one", "?"])
      expect(readAnswer(words)).toEqual({ yes: false, note: words });
    expect(readAnswer("No.")).toEqual({ yes: false });
  });

  it("finds what was written with a no", () => {
    expect(
      noteOf("The person said no. They wrote: Shorter. No jokes. Do not try the same again."),
    ).toBe("Shorter. No jokes.");
    expect(noteOf("The person said no. Do not try the same again.")).toBeNull();
    expect(noteOf(null)).toBeNull();
  });
});

it("finds unknown addresses in hidden copies too", () => {
  const person = (address: string) => ({ name: "", address });
  const email = { to: [person("a@x.example")], cc: [], bcc: [person("B@x.example")] };
  expect(unknownIn(email, ["b@x.example"])).toEqual([person("B@x.example")]);
});

it("writes a list as a file that no spreadsheet runs", () => {
  expect(
    toCsv(
      ["name", "note", "n"],
      [
        { name: 'Pat "P", Ltd', note: "=1+1", n: -4 },
        { name: null, note: "+49 30 1234" },
      ],
    ),
  ).toBe('name,note,n\r\n"Pat ""P"", Ltd",\'=1+1,-4\r\n,\'+49 30 1234,');
});

it("tells what was said on the way from the answer", () => {
  const blocks = blocksOf([
    event(null, "agent", "Let me look."),
    event(call("search_mail")),
    event(null, "agent", "Nobody waits for you."),
    event(null, "person", "And Omar?"),
    event(call("read_mail")),
  ]);
  expect(blocks.map((_, i) => isRemark(blocks, i))).toEqual([true, false, false, false, false]);
});

describe("newer questions", () => {
  it("shows a whole plan with who is new, and survives a broken one", () => {
    const people = [
      { address: "a@x.example", name: "A", known: true },
      { address: "b@x.example", name: "" },
      {},
    ];
    const preview = { summary: "Invite", steps: ["Write"], send: 2, people, trash: 0 };
    expect(approvalOf({ tool: "agree_plan", preview })).toEqual({
      kind: "agree",
      summary: "Invite",
      steps: ["Write"],
      send: 2,
      trash: 0,
      people: [
        { address: "a@x.example", name: "A", known: true },
        { address: "b@x.example", name: "", known: false },
      ],
    });
    expect(approvalOf({ tool: "agree_plan", preview: null })).toMatchObject({
      send: 0,
      people: [],
    });
  });

  it("brings along what the second reader found", () => {
    const checked = [{ id: "1", unread: false, findings: [{ quote: "free", why: "Made up." }] }];
    expect(approvalOf({ tool: "send_drafts", preview: { checked } })).toMatchObject({ checked });
    expect(approvalOf({ tool: "send_drafts", preview: {} })).toMatchObject({ checked: [] });
  });
});
