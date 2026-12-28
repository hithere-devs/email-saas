import { expect, it } from "vitest";
import { isUnwritten, swapSignature, withSignature } from "./signature";

it("puts the signature after the letter", () => {
  expect(withSignature("<p>Hi</p>", "Sam\nHithere")).toBe("<p>Hi</p><p></p><p>Sam<br>Hithere</p>");
  expect(withSignature("", "Sam")).toBe("<p></p><p></p><p>Sam</p>");
  expect(withSignature("<p>Hi</p>", " ")).toBe("<p>Hi</p>");
});

it("changes it with the sender, unless it was edited", () => {
  const letter = withSignature("<p>Hi</p>", "Sam");
  expect(swapSignature(letter, "Sam", "S. Rivera")).toBe("<p>Hi</p><p></p><p>S. Rivera</p>");
  expect(swapSignature(letter, "Sam", "")).toBe("<p>Hi</p>");
  expect(swapSignature("<p>Hi</p>", "", "Sam")).toBe(letter);
  expect(swapSignature("<p>Hi</p><p>Sam R</p>", "Sam", "S. Rivera")).toBe("<p>Hi</p><p>Sam R</p>");
});

it("knows an empty letter from a written one", () => {
  expect(isUnwritten(withSignature("", "Sam\nHithere"), "Sam\nHithere")).toBe(true);
  expect(isUnwritten("<p></p>", "")).toBe(true);
  expect(isUnwritten(withSignature("<p>Hi</p>", "Sam"), "Sam")).toBe(false);
});
