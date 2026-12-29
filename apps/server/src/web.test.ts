import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const site = vi.hoisted(() => ({ dir: "" }));
vi.hoisted(() => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough",
  });
});
// The frontend as it is served, without building it first.
vi.mock("./env", async (original) => {
  const web = join(import.meta.dirname, "../../web");
  site.dir = mkdtempSync(join(tmpdir(), "web-"));
  cpSync(join(web, "public"), site.dir, { recursive: true });
  cpSync(join(web, "index.html"), join(site.dir, "index.html"));
  return { ...(await original<typeof import("./env")>()), webDir: site.dir };
});

import { app } from "./app";

afterAll(() => rmSync(site.dir, { recursive: true, force: true }));

const get = async (path: string) => {
  const answer = await app.request(path);
  return {
    status: answer.status,
    type: answer.headers.get("content-type") ?? "",
    from: answer.headers.get("cross-origin-resource-policy"),
    bytes: Buffer.from(await answer.arrayBuffer()),
  };
};
const isPng = (bytes: Buffer) => bytes.subarray(1, 4).toString() === "PNG";
/** Width, height and kind of a PNG, from its first bytes. Kind 2 has no see-through layer. */
const png = (bytes: Buffer) => [bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[25]];

describe("the icon on a home screen", () => {
  it("is where an iPhone looks for it, solid, and may be fetched from outside", async () => {
    for (const path of ["/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"]) {
      const icon = await get(path);
      expect(icon).toMatchObject({ status: 200, type: "image/png", from: "cross-origin" });
      expect(png(icon.bytes)).toEqual([180, 180, 2]);
    }
    const old = await get("/favicon.ico");
    expect(old).toMatchObject({ status: 200, from: "cross-origin" });
    expect(old.type).toMatch(/^image\//);
  });

  it("is a picture at every address the page and the manifest name", async () => {
    const page = readFileSync(join(site.dir, "index.html"), "utf8");
    const named = [...page.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g)];
    const { icons } = JSON.parse((await get("/manifest.webmanifest")).bytes.toString());
    const paths = [
      ...named.map((m) => m[1] as string),
      ...icons.map((i: { src: string }) => i.src),
    ];
    expect(paths.length).toBeGreaterThan(6);
    for (const path of paths) {
      const icon = await get(path);
      expect([path, icon.status, icon.type.split("/")[0]]).toEqual([path, 200, "image"]);
      if (path.endsWith(".png")) expect(isPng(icon.bytes)).toBe(true);
    }
    // Phones can't use an SVG here, so it can't be the only one.
    expect(named.some((m) => m[1]?.endsWith(".png") && m[0].includes('"icon"'))).toBe(true);
  });
});

describe("other addresses", () => {
  it("say so when a file is missing, instead of sending the app", async () => {
    for (const path of [
      "/apple-touch-icon-120x120.png",
      "/robots.txt",
      "/icons/9.png",
      "/assets/x.js",
    ])
      expect([path, (await get(path)).status]).toEqual([path, 404]);
  });

  it("open the app, also when they end like a file", async () => {
    for (const path of ["/", "/sign-in", "/mail/today", "/mail/people/maya@studio.example"]) {
      const page = await get(path);
      expect([path, page.status, page.type.split(";")[0]]).toEqual([path, 200, "text/html"]);
      expect(page.from).toBe("same-origin");
    }
  });
});
