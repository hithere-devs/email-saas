import { expect, it } from "vitest";
import { MAX_BYTES, whatFits } from "./upload";

const file = (name: string, size: number) => ({ name, size });

it("counts what is already attached, and keeps later files that still fit", () => {
  const { fits, tooLarge } = whatFits(MAX_BYTES - 100, [
    file("a", 60),
    file("b", 60),
    file("c", 40),
  ]);
  expect(fits.map((f) => f.name)).toEqual(["a", "c"]);
  expect(tooLarge.map((f) => f.name)).toEqual(["b"]);
});
