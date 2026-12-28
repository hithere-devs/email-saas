import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { openWeb, readHtml } from "./web";

describe("reading a page", () => {
  it("keeps the text and the links, and drops the rest", () => {
    const page = readHtml(
      `<html><head><title>Fern &amp; Co</title><style>p{}</style></head><body>
      <nav><a href="/about">About us</a><a href="/jobs?x=1&amp;y=2#top">Jobs</a></nav>
      <script>track()</script><main><h1>We build bikes</h1><p>${"Since 1999 in Pune. ".repeat(15)}</p>
      <a href="mailto:hi@fern.example">Write to us</a><a href="javascript:alert(1)">No</a></main>
      <footer>Cookies</footer></body></html>`,
      "https://fern.example/",
    );
    expect(page.title).toBe("Fern & Co");
    expect(page.text).toContain("We build bikes");
    expect(page.text).not.toMatch(/track|Cookies|About us/);
    expect(page.links).toEqual([
      "About us: https://fern.example/about",
      "Jobs: https://fern.example/jobs?x=1&y=2",
      "Write to us: mailto:hi@fern.example",
    ]);
  });
});

describe("opening an address", () => {
  const server = createServer((_, response) => response.end("private")).listen(0, "127.0.0.1");
  afterAll(() => server.close());

  it("never reaches this machine or a private network", async () => {
    const { port } = server.address() as AddressInfo;
    for (const url of [
      `http://127.0.0.1:${port}/`,
      `http://localhost:${port}/`,
      `http://[::1]:${port}/`,
      "http://169.254.169.254/latest/meta-data/",
      "file:///etc/hosts",
      "https://10.0.0.1/",
    ])
      await expect(openWeb().read(url), url).rejects.toThrow(/not on the public web|could not/);
  });
});
