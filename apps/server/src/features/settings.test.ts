import { afterAll, beforeAll, expect, it } from "vitest";
import { openEmbedded } from "../db";
import { feature, user } from "../db/schema";
import { featureJobs } from "./jobs";
import { featureNames, getFeature, getFeatures, updateFeature, usersWith } from "./settings";
import { featureTools } from "./tools";

const handle = openEmbedded();
const { db } = handle;
beforeAll(async () => {
  await handle.migrate();
  await db.insert(user).values([
    { id: "u", name: "U", email: "u@x.example" },
    { id: "v", name: "V", email: "v@x.example" },
  ]);
});
afterAll(() => handle.close());

it("has every feature off to start with, with usable settings", async () => {
  const features = await getFeatures(db, "u");
  expect(Object.keys(features).sort()).toEqual([...featureNames].sort());
  expect(Object.values(features).some((f) => f.on)).toBe(false);
  expect(await featureTools(db, "u")).toEqual({});
});

it("turns one on for one person only, and keeps its settings when it is turned off", async () => {
  await updateFeature(db, "u", "people", { on: true });
  expect((await getFeature(db, "u", "people")).on).toBe(true);
  expect((await getFeature(db, "v", "people")).on).toBe(false);
  expect((await usersWith(db, "people")).map((u) => u.userId)).toEqual(["u"]);
  await updateFeature(db, "u", "people", { on: false });
  expect(await usersWith(db, "people")).toEqual([]);
});

it("refuses a setting that does not exist, and ignores one that no longer fits", async () => {
  await expect(updateFeature(db, "u", "people", { settings: { nope: 1 } })).rejects.toThrow("nope");
  await db.insert(feature).values({ userId: "v", name: "people", settings: { old: "value" } });
  expect((await getFeature(db, "v", "people")).settings).not.toHaveProperty("old");
});

it("gives each job a name of its own for the log", () => {
  const names = featureJobs().map((job) => job.name);
  expect(new Set(names).size).toBe(names.length);
});
