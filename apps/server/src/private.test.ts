import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { app } from "./app";
import { openEmbedded, useDatabase } from "./db";
import { user } from "./db/schema";
import { env } from "./env";

const handle = openEmbedded();
await handle.migrate();
useDatabase(handle);
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await handle.db.delete(user);
  env().SIGN_UPS = "off";
});
afterAll(async () => {
  env().SIGN_UPS = undefined;
  await handle.close();
});

const origin = env().APP_URL;
const post = (path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const join = (name: string) =>
  post("/api/auth/sign-up/email", {
    name,
    email: `${name}@test.example`,
    password: "correct horse battery",
  });
const welcome = async () =>
  (
    (await (await app.request("/api/trpc/welcome")).json()) as {
      result: { data: { json: { signUps: boolean; sampleMailbox: boolean } } };
    }
  ).result.data.json;

it("lets the first person into a private server, and nobody after that", async () => {
  expect(await welcome()).toMatchObject({ signUps: true });
  expect((await join("owner")).status).toBe(200);
  expect(await welcome()).toMatchObject({ signUps: false, sampleMailbox: false });
  const refused = await join("stranger");
  expect(refused.status).toBe(403);
  expect(((await refused.json()) as { message: string }).message).toContain("private");
  // Sample visitors are accounts as well.
  expect((await post("/api/auth/sign-in/anonymous", {})).ok).toBe(false);
  expect((await handle.db.select().from(user)).map((u) => u.name)).toEqual(["owner"]);
  // The owner still gets in.
  const back = await post("/api/auth/sign-in/email", {
    email: "owner@test.example",
    password: "correct horse battery",
  });
  expect(back.status).toBe(200);
});

it("stays open unless it was closed", async () => {
  env().SIGN_UPS = undefined;
  expect((await join("one")).status).toBe(200);
  expect((await join("two")).status).toBe(200);
});
