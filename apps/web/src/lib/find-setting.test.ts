import { describe, expect, it, vi } from "vitest";
// @ts-expect-error: a plain script, which also runs without a build
import { collect } from "../../scripts/settings-index.mjs";
import { findSettings } from "./find-setting";
import all from "./settings-index.json";

vi.mock("./routes", () => ({ go: vi.fn() }));

describe("the search for settings", () => {
  it("knows every setting there is", () => {
    // Run `pnpm --filter @hithere/web settings` when this fails.
    expect(all).toEqual(collect());
    expect(all.length).toBeGreaterThan(200);
  });

  it("finds by name first, then by what a setting says about itself", () => {
    expect(findSettings(all, "signature")[0]?.title).toMatch(/^Signature/);
    expect(findSettings(all, "quiet hours")[0]).toMatchObject({ page: "phone" });
    expect(findSettings(all, "second reader")[0]).toMatchObject({ page: "agent" });
    expect(findSettings(all, "zebra")).toEqual([]);
    expect(findSettings(all, "  ")).toEqual([]);
  });
});
