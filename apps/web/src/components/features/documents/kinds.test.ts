import { expect, it } from "vitest";
import { kindOf } from "./kinds";

it("knows which files can be opened here", () => {
  expect(kindOf("Plan.PDF", "application/octet-stream")).toBe("pdf");
  expect(kindOf("scan", "application/pdf")).toBe("pdf");
  expect(kindOf("list.xlsx", "")).toBe("excel");
  expect(kindOf("old.xls", "application/vnd.ms-excel")).toBeNull();
  expect(kindOf("photo.png", "image/png")).toBeNull();
  expect(kindOf("run.sh", "text/plain")).toBeNull();
});
