import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { canScroll, watchKeyboard } from "./keyboard";

const root = document.documentElement;
const seen = Object.assign(new EventTarget(), { height: 700, scale: 1, offsetTop: 0 });
const see = (now: Partial<typeof seen>) => {
  Object.assign(seen, { height: 700, scale: 1, offsetTop: 0 }, now);
  seen.dispatchEvent(new Event("resize"));
};

function list(scrollTop: number) {
  document.body.innerHTML = `<div style="overflow-y:auto"><p>Mail</p></div><footer>Bar</footer>`;
  const el = document.querySelector("div") as HTMLElement;
  Object.defineProperties(el, { scrollHeight: { value: 500 }, clientHeight: { value: 200 } });
  el.scrollTop = scrollTop;
  return { mail: document.querySelector("p"), bar: document.querySelector("footer") };
}
function drag(on: Element | null, by: number) {
  const touch = (type: string, clientY: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { touches: [{ clientX: 0, clientY }] });
    on?.dispatchEvent(event);
    return event;
  };
  touch("touchstart", 300);
  return touch("touchmove", 300 + by).defaultPrevented;
}

beforeAll(() => {
  vi.stubGlobal("visualViewport", seen);
  vi.stubGlobal("scrollTo", vi.fn());
  Object.defineProperty(root, "clientHeight", { value: 700 });
  watchKeyboard();
});
afterEach(() => see({}));

describe("the keyboard of an iPhone", () => {
  it("makes the app as high as what is left, and gives the room back", () => {
    see({ height: 380 });
    expect(root.style.getPropertyValue("--seen")).toBe("380px");
    expect(root.hasAttribute("data-typing")).toBe(true);
    see({});
    expect(root.style.getPropertyValue("--seen")).toBe("");
    expect(root.hasAttribute("data-typing")).toBe(false);
  });

  it("isn't mistaken for a small difference, or for zooming in", () => {
    see({ height: 676 });
    expect(root.hasAttribute("data-typing")).toBe(false);
    see({ height: 350, scale: 2 });
    expect(root.hasAttribute("data-typing")).toBe(false);
  });

  it("puts the page back when the phone moves it up", () => {
    vi.mocked(window.scrollTo).mockClear();
    see({ height: 380, offsetTop: 90 });
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("keeps the page still, and lets lists scroll", () => {
    see({ height: 380 });
    expect(drag(list(100).mail, -50)).toBe(false);
    expect(drag(list(100).mail, 50)).toBe(false);
    expect(drag(list(0).mail, 50)).toBe(true);
    expect(drag(list(300).mail, -50)).toBe(true);
    expect(drag(list(100).bar, -50)).toBe(true);
  });

  it("leaves dragging alone without a keyboard", () => {
    expect(drag(list(0).bar, 50)).toBe(false);
  });
});

it("knows which way a list can still go", () => {
  expect(canScroll(list(0).mail, 20)).toBe(false);
  expect(canScroll(list(0).mail, -20)).toBe(true);
  expect(canScroll(list(0).bar, -20)).toBe(false);
});
