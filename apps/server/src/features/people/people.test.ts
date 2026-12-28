import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { workNext } from "../../agent/run";
import { startTask } from "../../agent/tasks";
import { prepareNext } from "../../ai/autopilot";
import { openEmbedded } from "../../db";
import { agentCall, mailbox, person, personNote, thread, tracking, user } from "../../db/schema";
import { receiveMail } from "../../mail/receive";
import { createSampleMailbox } from "../../mail/sample";
import { fakeAgent, fakeModel } from "../../test-model";
import { updateFeature } from "../settings";
import { aboutNext, writeAbout } from "./ai";
import { joinByThemselves, remindToWrite } from "./jobs";
import {
  addNote,
  changeNote,
  getPerson,
  joinPeople,
  keepApart,
  likelySame,
  listPeople,
  type PeopleQuery,
  peopleFacets,
  personFiles,
  personThreads,
  splitPerson,
  updatePerson,
} from "./people";

// Files are read in threads and pages are counted in SQL, which takes longer on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const handle = openEmbedded();
await handle.migrate();
const { db } = handle;
afterAll(() => handle.close());

const maya = "maya@northwind.example";
const priya = "priya@papercrane.example";
const atHome = "priya.nair@homemail.example";
let box = "";
const names = async (query: Partial<PeopleQuery> = {}, userId = "sam") =>
  (await listPeople(db, userId, { who: "people", sort: "name", ...query })).people.map(
    (p) => p.name,
  );
const page = async (address: string) => {
  const found = await getPerson(db, "sam", address);
  if (!found) throw new Error(`Nobody at ${address}`);
  return found;
};
const turnOn = (settings = {}) => updateFeature(db, "sam", "people", { on: true, settings });

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  box = await createSampleMailbox(db, "sam");
});

describe("the list", () => {
  it("has people, and leaves out programs until they are wanted", async () => {
    const people = await names();
    expect(people).toContain("Maya Chen");
    expect(people).not.toContain("The Weekly Build");
    expect(people).not.toContain("Lumen Bank");
    expect(people).not.toContain("Sam Rivera");
    expect(await names({ who: "everyone" })).toContain("The Weekly Build");
    const written = await names({ who: "written" });
    expect(written).toContain("Tomas Lindqvist");
    expect(written).not.toContain("Leela Rivera");
  });

  it("is sorted and narrowed down as asked", async () => {
    expect((await names({ sort: "recent" }))[0]).toBe("Maya Chen");
    expect((await names({ sort: "most" }))[0]).toBe("Maya Chen");
    // Leela wrote longest ago of those who wait for an answer.
    expect((await names({ sort: "waiting" }))[0]).toBe("Leela Rivera");
    expect(await names({ search: "north chen" })).toEqual(["Maya Chen"]);
    expect(await names({ search: "100%" })).toEqual([]);
    expect(await names({ organisation: "fjordworks.example" })).toEqual([
      "Ines Duarte",
      "Tomas Lindqvist",
    ]);
    await updatePerson(db, "sam", maya, { tags: ["Team", " team ", "Launch"] });
    expect(await names({ tag: "Team" })).toEqual(["Maya Chen"]);
    const facets = await peopleFacets(db, "sam", { who: "people" });
    expect(facets.tags.map((t) => t.name)).toEqual(["Launch", "Team"]);
    expect(facets.organisations[0]?.count).toBe(2);
    // An address anyone can have is no organisation.
    expect(facets.organisations.map((o) => o.name)).not.toContain("homemail.example");
  });

  it("comes in pages without gaps", async () => {
    const all = await names();
    const got: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const { people, next } = await listPeople(db, "sam", {
        who: "people",
        sort: "name",
        offset,
        limit: 3,
      });
      got.push(...people.map((p) => p.name));
      offset = next;
    }
    expect(got).toEqual(all);
  });

  it("is only about your own mail", async () => {
    expect(await names({}, "eve")).toEqual([]);
    expect(await getPerson(db, "eve", maya)).toBeNull();
    expect((await personThreads(db, "eve", maya)).threads).toEqual([]);
    expect(await personFiles(db, "eve", maya)).toEqual([]);
    const note = await addNote(db, "sam", maya, "Likes short mails");
    expect(await changeNote(db, "eve", note?.id as string, "Mine now")).toBe(false);
    await updatePerson(db, "eve", maya, { tags: ["Hers"] });
    expect((await page(maya)).tags).toEqual([]);
  });
});

describe("a person's page", () => {
  it("counts mail each way and how fast each side answers", async () => {
    const { numbers, organisation } = await page(maya);
    expect(organisation).toBe("northwind.example");
    expect(numbers).toMatchObject({ received: 4, sent: 2, conversations: 2, lastByYou: false });
    // Maya answered after 24 and 25 hours, Sam after 4 and 5.
    expect(Math.round(numbers.theyTakeHours ?? 0)).toBeGreaterThanOrEqual(24);
    expect(Math.round(numbers.theyTakeHours ?? 0)).toBeLessThanOrEqual(25);
    expect(numbers.youTakeHours).toBeCloseTo(4.5, 1);
    expect(numbers.waitingSince).toBeInstanceOf(Date);
  });

  it("counts opens only for mail that went to them alone", async () => {
    // The mail to Maya had a copy for Omar, so nobody knows who opened it.
    expect((await page(maya)).numbers.opens).toEqual({ tracked: 0, opened: 0, clicked: 0 });
    expect((await page("nadia@kitework.example")).numbers.opens).toMatchObject({
      tracked: 1,
      opened: 1,
    });
    await db.update(tracking).set({ lastClickedAt: new Date() });
    expect((await page("nadia@kitework.example")).numbers.opens?.clicked).toBe(1);
    expect((await getPerson(db, "sam", maya, { showOpens: false }))?.numbers.opens).toBeNull();
  });

  it("shows conversations from every mailbox, and the files", async () => {
    const other = await createSampleMailbox(db, "sam", { another: true });
    const { threads } = await personThreads(db, "sam", maya);
    expect(threads).toHaveLength(4);
    expect(new Set(threads.map((t) => t.mailboxId))).toEqual(new Set([box, other]));
    const files = await personFiles(db, "sam", priya);
    expect(new Set(files.map((f) => f.name))).toEqual(
      new Set(["concepts.pdf", "type-samples.png", "invoice-1042.pdf"]),
    );
    // Mail in the trash is gone from here too.
    await db.update(thread).set({ status: "trash" }).where(eq(thread.subject, "Q1 launch plan"));
    expect((await personThreads(db, "sam", maya)).threads).toHaveLength(2);
  });

  it("keeps notes, and lets them be changed and removed", async () => {
    await addNote(db, "sam", " Maya@Northwind.example ", "Prefers calls");
    const [note] = (await page(maya)).notes;
    expect(note?.text).toBe("Prefers calls");
    expect(await changeNote(db, "sam", note?.id as string, "Prefers mail")).toBe(true);
    expect((await page(maya)).notes[0]?.text).toBe("Prefers mail");
    expect(await changeNote(db, "sam", note?.id as string, null)).toBe(true);
    expect((await page(maya)).notes).toEqual([]);
    expect(await db.select().from(person)).toHaveLength(1);
  });
});

describe("one person with two addresses", () => {
  it("is suggested, never done by itself, and can be undone", async () => {
    await turnOn();
    await joinByThemselves(db);
    expect((await names()).filter((n) => n === "Priya Nair")).toHaveLength(2);
    expect(await likelySame(db, "sam", priya)).toMatchObject([
      { person: { address: priya }, others: [{ address: atHome }] },
    ]);
    await addNote(db, "sam", atHome, "Loves the harbour");
    await updatePerson(db, "sam", atHome, { tags: ["Friend"] });
    await updatePerson(db, "sam", priya, { tags: ["Design"] });
    await joinPeople(db, "sam", priya, atHome);

    const joined = await page(atHome);
    expect(joined).toMatchObject({ addresses: [atHome, priya], tags: ["Design", "Friend"] });
    expect(joined.notes).toHaveLength(1);
    expect(joined.numbers).toMatchObject({ received: 3, sent: 2, conversations: 3 });
    expect((await names()).filter((n) => n === "Priya Nair")).toHaveLength(1);
    expect(await likelySame(db, "sam")).toEqual([]);

    expect(await splitPerson(db, "sam", atHome)).toBe(true);
    expect((await page(atHome)).addresses).toEqual([atHome]);
    expect((await page(priya)).notes).toHaveLength(1);
    // They were taken apart on purpose, so nobody asks again.
    expect(await likelySame(db, "sam")).toEqual([]);
  });

  it("is joined by itself only for those who chose that", async () => {
    await turnOn({ joining: "auto" });
    await joinByThemselves(db);
    expect((await page(priya)).addresses).toHaveLength(2);
  });

  it("is not suggested after a no, nor for the name of a desk", async () => {
    await keepApart(db, "sam", priya, [atHome]);
    const to = [{ name: "Sam", address: "sam@rivera.example" }];
    for (const address of ["ann@a.example", "bob@b.example"])
      await receiveMail(db, box, {
        subject: "Hi",
        from: { name: "Customer Support", address },
        to,
        html: "Hi",
      });
    expect(await likelySame(db, "sam")).toEqual([]);
  });
});

describe("keeping in touch", () => {
  const DAY = 86_400_000;
  /** Noon where the person is. */
  const noon = (days: number) => {
    const date = new Date(Date.now() + days * DAY);
    date.setUTCHours(12, 0, 0, 0);
    return date;
  };

  it("says it once when the time has come, by day, and again after the next round", async () => {
    await turnOn();
    await updatePerson(db, "sam", maya, { keepWeeks: 2 });
    const say = vi.fn(async () => {});
    await remindToWrite(db, noon(5), say);
    expect(say).not.toHaveBeenCalled();
    expect(await names({ due: true, now: noon(20) })).toEqual(["Maya Chen"]);
    const night = noon(20);
    night.setUTCHours(3);
    await remindToWrite(db, night, say);
    expect(say).not.toHaveBeenCalled();
    await remindToWrite(db, noon(20), say);
    await remindToWrite(db, noon(21), say);
    expect(say).toHaveBeenCalledTimes(1);
    const [first] = say.mock.calls as unknown as [
      unknown,
      string,
      { title: string; url: string },
    ][];
    expect(first?.[1]).toBe("sam");
    expect(first?.[2]).toMatchObject({
      title: "Time to write to Maya Chen",
      url: "/mail/people/maya%40northwind.example",
    });

    await updatePerson(db, "sam", maya, { quietUntil: noon(30) });
    expect(await names({ due: true, now: noon(25) })).toEqual([]);
    await remindToWrite(db, noon(31), say);
    expect(say).toHaveBeenCalledTimes(2);
  });

  it("is silent when it is turned off", async () => {
    await turnOn({ keepTell: false });
    await updatePerson(db, "sam", maya, { keepWeeks: 1 });
    const say = vi.fn(async () => {});
    await remindToWrite(db, noon(30), say);
    await updateFeature(db, "sam", "people", { on: false, settings: { keepTell: true } });
    await remindToWrite(db, noon(30), say);
    expect(say).not.toHaveBeenCalled();
  });
});

describe("AI and people", () => {
  const summary = {
    who: "Maya leads the launch at Northwind.",
    open: [
      { text: "Approve the budget", by: "you", email: 6, settled: false },
      { text: "Send the board page", by: "them", email: 3, settled: true },
      { text: "Something made up", by: "them", email: 44, settled: false },
    ],
  };

  it("sums someone up, and drops what names no real email", async () => {
    const { model, asked } = fakeModel([summary]);
    const about = await writeAbout(db, model, "sam", maya);
    expect(about?.open.map((o) => o.text)).toEqual(["Approve the budget"]);
    expect((await page(maya)).about?.who).toContain("Northwind");
    expect(asked[0]).toContain("Autumn numbers");
    expect(asked[0]).not.toContain("harbour");
  });

  it("does so by itself only when asked to, and not again without new mail", async () => {
    const { model, asked } = fakeModel([summary]);
    await turnOn({ aboutFrom: 5 });
    expect(await aboutNext(db, model)).toBe(false);
    await turnOn({ about: "auto" });
    expect(await aboutNext(db, model)).toBe(true);
    expect(await aboutNext(db, model)).toBe(false);
    const later = new Date(Date.now() + 60 * 86_400_000);
    expect(await aboutNext(db, model, { now: later })).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it("gives notes to the AI that writes only when that is allowed", async () => {
    await turnOn();
    await addNote(db, "sam", maya, "Just became a mother");
    const answer = {
      lane: "read",
      ask: null,
      summary: "x",
      dueSaid: null,
      dueAt: null,
      choices: [],
      rules: [],
    };
    const { model, asked } = fakeModel([answer]);
    const read = async () => {
      await db.update(thread).set({ preparedAt: null }).where(eq(thread.subject, "Q1 launch plan"));
      await prepareNext(db, model);
    };
    await read();
    expect(asked[0]).not.toContain("mother");
    await turnOn({ notesForAi: true });
    await read();
    expect(asked[1]).toContain("Just became a mother");
    await updateFeature(db, "sam", "people", { on: false });
    await read();
    expect(asked[2]).not.toContain("mother");
  });

  it("lets the agent look people up, tag them and write notes", async () => {
    await turnOn();
    await addNote(db, "sam", maya, "Secret thing");
    const { id } = await startTask(db, "sam", { text: "Go" });
    const steps = [
      { tool: "read_person", input: { person: "Maya Chen" } },
      {
        tool: "tag_people",
        input: { people: [maya, "Omar Haddad", "nobody@x.example"], add: ["Launch"] },
      },
      { tool: "list_people_by", input: { tag: "Launch" } },
      { tool: "note_about_person", input: { person: maya, note: "Owns the budget" } },
      { tool: "read_person", input: { person: "Priya Nair" } },
    ];
    await workNext(db, { model: fakeAgent(steps).model, embed: null });
    const out = (await db.select().from(agentCall).where(eq(agentCall.taskId, id))).map(
      (c) => c.output,
    );
    expect(out[0]).toContain("4 emails from them, 2 to them");
    expect(out[0]).not.toContain("Secret thing");
    expect(out[1]).toContain("Changed 2 of 3");
    expect(out[2]).toContain("2 people");
    expect(await db.select().from(personNote)).toHaveLength(2);
    expect(out[4]).toContain("Several people fit");
  });
});

it("goes with the account", async () => {
  await addNote(db, "sam", maya, "x");
  await db.delete(mailbox).where(eq(mailbox.id, box));
  // Notes are the person's own and outlive a mailbox that was removed.
  expect((await getPerson(db, "sam", maya))?.notes).toHaveLength(1);
  await db.delete(user).where(eq(user.id, "sam"));
  expect(await db.select().from(person)).toEqual([]);
});
