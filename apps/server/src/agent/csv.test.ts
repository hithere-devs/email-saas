import { expect, it } from "vitest";
import { parseCsv, toTable } from "./csv";

it("reads lists the way spreadsheets write them", () => {
  const text =
    '\ufeffFull Name,E-mail,Notes\r\n"Chen, Maya",maya@x.example,"Says ""hi""\nand more"\r\n,,\r\nOmar,omar@x.example';
  expect(toTable(parseCsv(text))).toEqual({
    columns: ["full_name", "e_mail", "notes"],
    rows: [
      { full_name: "Chen, Maya", e_mail: "maya@x.example", notes: 'Says "hi"\nand more' },
      { full_name: "Omar", e_mail: "omar@x.example", notes: "" },
    ],
  });
  expect(parseCsv("a;b\n1,5;2")).toEqual([
    ["a", "b"],
    ["1,5", "2"],
  ]);
  expect(toTable(parseCsv("Name\tName\t\nA\tB\tC")).columns).toEqual([
    "name",
    "name_2",
    "column_3",
  ]);
});
