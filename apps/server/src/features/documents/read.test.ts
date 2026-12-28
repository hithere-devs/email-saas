import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { kindOf } from "./kinds";
import { type Limits, readDocument } from "./read";
import { readSafely } from "./reader";
import { makeCsv, makeExcel, makePdf, makeWord, pack, packageOf } from "./write";

// Files are read in threads and pages are counted in SQL, which takes longer on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const limits: Limits = { pages: 100, rows: 1000 };
const read = (name: string, data: Uint8Array | string, some: Partial<Limits> = {}) =>
  readDocument(
    { name, mimeType: "", data: typeof data === "string" ? Buffer.from(data) : data },
    { ...limits, ...some },
  );
const words = async (name: string, data: Uint8Array | string) =>
  (await read(name, data)).parts.map((p) => p.text).join("\n");

describe("what kind of file it is", () => {
  it("trusts the ending over a vague type", () => {
    expect(kindOf("plan.PDF", "application/octet-stream")).toBe("pdf");
    expect(kindOf("no ending", "application/pdf")).toBe("pdf");
    expect(kindOf("list.csv", "text/plain")).toBe("csv");
    expect(kindOf("run.exe", "text/plain")).toBeNull();
    expect(kindOf("photo.png", "image/png")).toBeNull();
    expect(kindOf("old.xls", "application/vnd.ms-excel")).toBeNull();
  });
});

describe("a PDF", () => {
  it("gives the text of each page with its number", async () => {
    const found = await read(
      "a.pdf",
      makePdf([["Launch plan", "Budget (final): $10,500"], [], ["Page three"]]),
    );
    expect(found).toMatchObject({ kind: "pdf", total: 3, cut: false, note: null });
    expect(found.parts.map((p) => p.name)).toEqual(["Page 1", "Page 2", "Page 3"]);
    expect(found.parts[0]?.text).toBe("Launch plan\nBudget (final): $10,500");
  });
  it("stops at the most pages, and says so", async () => {
    const found = await read("a.pdf", makePdf([["One"], ["Two"], ["Three"]]), { pages: 2 });
    expect(found).toMatchObject({ total: 3, cut: true });
    expect(found.parts).toHaveLength(2);
  });
  it("says when it is a scan, or damaged", async () => {
    expect((await read("scan.pdf", makePdf([[], []]))).note).toContain("scan");
    await expect(read("bad.pdf", "not a pdf")).rejects.toThrow("damaged");
  });
});

/** A sheet the way Excel saves it: shared texts, dates as numbers, gaps, and a formula. */
const workbook = pack({
  ...packageOf("xl/workbook.xml", "spreadsheetml.sheet.main"),
  "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="Money &amp; dates" sheetId="1" r:id="rId7"/><sheet name="Secret" state="hidden" sheetId="2" r:id="rId8"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId7" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId8" Type="x/worksheet" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="rId9" TargetMode="External" Target="https://evil.example/x"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst><si><t>Name</t></si><si><r><t>Ma</t></r><r><t>ya</t></r><rPh><t>x</t></rPh></si></sst>`,
  "xl/styles.xml": `<styleSheet><numFmts><numFmt numFmtId="170" formatCode="dd/mm/yyyy hh:mm"/><numFmt numFmtId="171" formatCode="&quot;due&quot; 0.00"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="10"/></cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Total</t></is></c></row><row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"><v>46023</v></c><c r="C3"><f>WEBSERVICE("https://evil.example")</f><v>0.30000000000000004</v></c><c r="D3" s="2"><v>46023.5</v></c><c r="E3" s="3"><v>12</v></c><c r="F3" s="4"><v>0.125</v></c><c r="G3" t="b"><v>1</v></c></row><row r="4"><c r="A4" s="1"/></row></sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`,
});

describe("Excel", () => {
  it("reads values as they look, and never the formula", async () => {
    const found = await read("a.xlsx", workbook);
    expect(found).toMatchObject({ kind: "excel", total: 2, cut: false });
    expect(found.parts[0]).toMatchObject({
      name: "Money & dates",
      rows: [
        ["Name", "", "Total"],
        [],
        ["Maya", "2026-01-01", "0.3", "2026-01-01 12:00", "12", "12.5%", "Yes"],
      ],
    });
    expect(found.parts[1]?.name).toBe("Secret (hidden)");
    expect(JSON.stringify(found)).not.toContain("evil");
  });
  it("keeps to the most rows, in pieces with the right numbers", async () => {
    const rows = Array.from({ length: 700 }, (_, i) => [`row ${i + 1}`, String(i)]);
    const found = await read("a.xlsx", makeExcel([{ name: "All", rows }]), { rows: 500 });
    expect(found.cut).toBe(true);
    expect(found.parts.map((p) => [p.first, p.rows?.length])).toEqual([
      [1, 200],
      [201, 200],
      [401, 100],
    ]);
  });
  it("reads back what it writes", async () => {
    const rows = [
      ["Name", "Phone"],
      ['Zoë "Z" <b>', "0049 170"],
      ["=1+1", "-4.5"],
    ];
    const found = await read(
      "a.xlsx",
      makeExcel([
        { name: "A/B", rows },
        { name: "a b", rows: [] },
      ]),
    );
    expect(found.parts[0]).toMatchObject({ name: "A B", rows });
    expect(found.parts[1]?.name).toBe("a b 2");
  });
});

describe("other kinds", () => {
  it("reads Word with its lists and tables", async () => {
    const text = await words(
      "a.docx",
      makeWord(
        ["Clause 4", "Either side may end this."],
        [
          ["Item", "Price"],
          ["Lamp", "$84"],
        ],
      ),
    );
    expect(text).toBe("Clause 4\n\nEither side may end this.\n\nItem  Price\nLamp  $84");
  });
  it("reads slides in their own order, with what is said", async () => {
    const slide = (text: string) => `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
    const deck = pack({
      ...packageOf("ppt/presentation.xml", "presentationml.presentation.main"),
      "ppt/presentation.xml": `<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Type="x/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="x/slide" Target="slides/slide2.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": slide("Thanks"),
      "ppt/slides/slide2.xml": slide("Welcome"),
      "ppt/slides/_rels/slide2.xml.rels": `<Relationships><Relationship Id="rId1" Type="x/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
      "ppt/notesSlides/notesSlide1.xml": slide("Smile first"),
    });
    const found = await read("a.pptx", deck);
    expect(found.parts).toEqual([
      { name: "Slide 1", text: "Welcome\n\nNotes: Smile first" },
      { name: "Slide 2", text: "Thanks" },
    ]);
  });
  it("reads tables, pages, notes and saved mail", async () => {
    expect(
      (
        await read(
          "a.csv",
          makeCsv([
            ["a", "b"],
            ["1", "x, y"],
          ]),
        )
      ).parts[0]?.rows,
    ).toEqual([
      ["a", "b"],
      ["1", "x, y"],
    ]);
    expect(await words("a.html", "<h1>Hi</h1><script>bad()</script><p>There</p>")).toBe(
      "Hi\nThere",
    );
    expect(await words("a.txt", Buffer.from("caf\xe9", "latin1"))).toBe("café");
    await expect(words("a.txt", Buffer.from([1, 0, 2]))).rejects.toThrow("not a text file");
    const mail =
      "From: Maya <maya@x.example>\nTo: sam@x.example\nSubject: Lunch\nDate: Mon, 4 Jan 2027 10:00:00 +0000\nContent-Type: text/plain\n\nAt noon?";
    expect(await words("a.eml", mail)).toBe(
      "From: Maya <maya@x.example>\nTo: <sam@x.example>\nSent: 2027-01-04 10:00\nSubject: Lunch\n\nAt noon?",
    );
  });
  it("makes formulas in a CSV harmless", () => {
    expect(makeCsv([["=HYPERLINK(1)", "-5", "+49 1"]]).toString()).toContain(
      "'=HYPERLINK(1),-5,'+49 1",
    );
  });
});

describe("a file from a stranger", () => {
  it("is refused when it would unpack to something huge", async () => {
    const bomb = zipSync({ "word/document.xml": new Uint8Array(90_000_000) });
    expect(bomb.length).toBeLessThan(200_000);
    await expect(read("bomb.docx", bomb)).rejects.toThrow("too large inside");
  });
  it("cannot define its own entities", async () => {
    const bomb = zipSync({
      "word/document.xml": strToU8(
        `<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b SYSTEM "file:///etc/hosts">]><w:p><w:t>&a;&b;</w:t></w:p>`,
      ),
    });
    expect(await words("a.docx", bomb)).toBe("&a;&b;");
  });
  it("says when it is locked with a password", async () => {
    const locked = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(100)]);
    await expect(read("a.xlsx", locked)).rejects.toThrow("password");
  });
  it("is read in a thread that can be stopped", async () => {
    const file = { name: "a.pdf", mimeType: "", data: makePdf([["Hello there"]]) };
    expect((await readSafely(file, limits)).parts[0]?.text).toBe("Hello there");
    await expect(readSafely(file, limits, { time: 1 })).rejects.toThrow("too long");
    await expect(readSafely({ ...file, name: "a.png" }, limits)).rejects.toThrow(
      "can't be read here",
    );
    // Several at once still all get their turn, also behind reading that goes on by itself.
    const many = await Promise.all(
      [1, 2, 3, 4].map((n) => readSafely(file, limits, { person: n > 2 })),
    );
    expect(many).toHaveLength(4);
  }, 20_000);
});
