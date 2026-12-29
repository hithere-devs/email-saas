import { expect, it } from "vitest";
import { fitFrame } from "./fit-frame";

function mail(wide: number, screen = 360) {
  const page = document.implementation.createHTMLDocument();
  Object.defineProperties(page.documentElement, {
    clientWidth: { value: screen },
    scrollWidth: { value: Math.max(wide, screen) },
  });
  Object.defineProperty(page.body, "scrollHeight", { value: 1000 });
  return page;
}

it("leaves mail alone that fits", () => {
  const page = mail(300);
  expect(fitFrame(page)).toBe(1000);
  expect(page.body.style.transform).toBe("");
});

it("makes a wide newsletter smaller until it fits", () => {
  const page = mail(600);
  expect(fitFrame(page)).toBe(600);
  expect(page.body.style.transform).toBe("scale(0.6)");
  expect(page.documentElement.style.overflow).toBe("hidden");
});

it("doesn't make mail too small to read", () => {
  const page = mail(3600);
  expect(fitFrame(page)).toBe(450);
  expect(page.body.style.transform).toBe("scale(0.45)");
  expect(page.documentElement.style.overflow).toBe("");
});
