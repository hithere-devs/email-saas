import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { catchDownloads, fileName } from "./save-file";

const share = vi.fn(async (_: { files: File[] }) => {});
const get = vi.fn(async () => {
  const headers = { "Content-Disposition": "attachment; filename*=UTF-8''Offer%20%C3%BC.pdf" };
  return new Response("text", { headers });
});

beforeAll(() => {
  vi.stubGlobal("navigator", { userAgent: "iPhone", standalone: true, share });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("fetch", get);
  catchDownloads();
});
afterEach(() => vi.clearAllMocks());

const press = (html: string) => {
  document.body.innerHTML = html;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  document.querySelector("b")?.dispatchEvent(event);
  return event.defaultPrevented;
};

it("hands a file to the phone, and the app stays where it is", async () => {
  expect(press(`<a href="/api/files/1" download><b>Offer</b></a>`)).toBe(true);
  await vi.waitFor(() => expect(share).toHaveBeenCalled());
  expect(share.mock.calls[0]?.[0].files[0]?.name).toBe("Offer ü.pdf");
});

it("leaves other links alone", () => {
  expect(press(`<a href="#x"><b>Page</b></a>`)).toBe(false);
  expect(get).not.toHaveBeenCalled();
});

it("names a file after its link when nothing else does", () => {
  expect(fileName(null, "People.csv")).toBe("People.csv");
  expect(fileName(null, "")).toBe("file");
});
