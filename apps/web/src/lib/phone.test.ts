import { describe, expect, it } from "vitest";
import { deviceName, readArrived } from "./phone";

describe("what other apps hand over", () => {
  it("reads an address to write to, with everything in it", () => {
    const link =
      "mailto:maya+work@x.example,omar@x.example?subject=Hi%20there&cc=a@x.example&body=One%0ATwo";
    expect(readArrived(`?mailto=${encodeURIComponent(link)}`)).toEqual({
      do: "write",
      to: [
        { name: "", address: "maya+work@x.example" },
        { name: "", address: "omar@x.example" },
      ],
      cc: [{ name: "", address: "a@x.example" }],
      subject: "Hi there",
      text: "One\nTwo",
    });
  });
  it("puts a shared page into a new email, its address once", () => {
    expect(
      readArrived("?share_title=News&share_text=Look&share_url=https://x.example/"),
    ).toMatchObject({
      subject: "News",
      text: "Look\n\nhttps://x.example/",
    });
    expect(
      readArrived("?share_text=See https://x.example/&share_url=https://x.example/"),
    ).toMatchObject({ text: "See https://x.example/" });
  });
  it("knows the shortcuts of the icon, and leaves everything else alone", () => {
    expect(readArrived("?do=search")).toEqual({ do: "search" });
    expect(readArrived("?do=write")).toMatchObject({ do: "write", to: [] });
    expect(readArrived("?task=abc")).toBeNull();
  });
});

it("names devices so people can tell them apart", () => {
  expect(
    deviceName(
      "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/159.0 Mobile Safari/537.36",
    ),
  ).toBe("Chrome on Android");
  expect(
    deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) Version/27.0 Safari/604.1"),
  ).toBe("Safari on iPhone");
});
