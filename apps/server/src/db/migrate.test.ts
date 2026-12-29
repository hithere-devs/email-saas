import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { expect, it, vi } from "vitest";
import { serverRoot } from "../env";

// Each test builds a database from the first step to the last, which a busy machine does slowly.
vi.setConfig({ testTimeout: 30_000 });

const folder = join(serverRoot, "drizzle");
const files = readdirSync(folder)
  .filter((name) => name.endsWith(".sql"))
  .sort();

it("lets autopilot read old open mail again, and stops waiting for the user themselves", async () => {
  const client = new PGlite({ extensions: { vector } });
  const run = async (names: string[]) => {
    for (const name of names) await client.exec(readFileSync(join(folder, name), "utf8"));
  };
  const at = files.findIndex((name) => name.startsWith("0006"));
  await run(files.slice(0, at));
  await client.exec(`
    insert into "user" (id, name, email) values ('u', 'Sam', 'sam@x.example');
    insert into mailbox (id, user_id, provider, address, name) values ('b', 'u', 'gmail', 'sam@x.example', 'Sam');
  `);
  const maya = '[{"name":"Maya","address":"maya@x.example"}]';
  const add = (id: string, lane: string, extra: Record<string, unknown> = {}) => {
    const row = {
      id,
      mailbox_id: "b",
      subject: id,
      people: maya,
      last_message_at: "2026-01-01",
      lane,
      external_id: id,
      status: "inbox",
      remote_status: "inbox",
      sorted_by: "rules",
      prepared_at: "2026-01-02",
      prepare_attempts: 3,
      ...extra,
    };
    const names = Object.keys(row);
    return client.query(
      `insert into thread (${names.join()}) values (${names.map((_, i) => `$${i + 1}`).join()})`,
      Object.values(row),
    );
  };
  await add("reply", "reply");
  await add("waiting", "waiting", { remote_status: "done" });
  await add("read", "read");
  await add("filed", "reply", { status: "done" });
  await add("person", "reply", { sorted_by: "person" });
  await add("sample", "reply", { external_id: null });
  const choices = '[{"label":"Send a nudge","text":"Hi"}]';
  await add("self", "waiting", { people: "[]", remote_status: "done", choices });

  await run(files.slice(at));
  const { rows } = await client.query<Record<string, unknown>>(
    "select id, lane, status, prepared_at, prepare_attempts, choices, to_archive from thread",
  );
  const unread = rows.filter((row) => row.prepared_at === null && row.prepare_attempts === 0);
  expect(unread.map((row) => row.id).sort()).toEqual(["reply", "waiting"]);
  // Its status matches Gmail's again, so nothing is moved there.
  expect(rows.find((row) => row.id === "self")).toMatchObject({
    lane: "read",
    status: "done",
    choices: [],
  });
  expect(rows.some((row) => row.to_archive)).toBe(false);
  const boxes = await client.query("select archive_on_done from mailbox");
  expect(boxes.rows).toEqual([{ archive_on_done: false }]);
  await client.close();
});

it("moves the autopilot settings of a person to each of their mailboxes", async () => {
  const client = new PGlite({ extensions: { vector } });
  const at = files.findIndex((name) => name.startsWith("0007"));
  for (const name of files.slice(0, at))
    await client.exec(readFileSync(join(folder, name), "utf8"));
  await client.exec(`
    insert into "user" (id, name, email) values ('u', 'Sam', 'sam@x.example'), ('v', 'Eve', 'eve@x.example');
    insert into mailbox (id, user_id, provider, address, name) values
      ('a', 'u', 'gmail', 'sam@x.example', 'Sam'),
      ('b', 'u', 'sample', 'sam.home@x.example', 'Sam'),
      ('c', 'v', 'gmail', 'eve@x.example', 'Eve');
    insert into autopilot (user_id, enabled, follow_up_days, style, style_by, about, time_zone)
      values ('u', false, 5, 'Short.', 'person', 'Lives in Pune', 'Asia/Kolkata');
    insert into rule (id, user_id, text, action) values ('r', 'u', 'Star it', '{"starred":true}');
    insert into thread (id, mailbox_id, external_id, subject, people, lane, status, sorted_by, last_message_at, prepared_at) values
      ('recent', 'a', 'x1', 's', '[]', 'read', 'inbox', 'model', now() - interval '1 day', now()),
      ('older', 'a', 'x2', 's', '[]', 'read', 'inbox', 'model', now() - interval '20 days', now()),
      ('done', 'a', 'x3', 's', '[]', 'read', 'done', 'model', now() - interval '1 day', now()),
      ('moved', 'a', 'x4', 's', '[]', 'rest', 'inbox', 'person', now() - interval '1 day', now());
  `);
  for (const name of files.slice(at)) await client.exec(readFileSync(join(folder, name), "utf8"));
  const boxes = await client.query(
    "select id, label, autopilot_on, follow_up_days, style, style_by, about from mailbox order by id",
  );
  const settings = {
    autopilot_on: false,
    follow_up_days: 5,
    style: "Short.",
    style_by: "person",
    about: "Lives in Pune",
  };
  expect(boxes.rows).toEqual([
    { id: "a", label: "sam", ...settings },
    { id: "b", label: "sam.home", ...settings },
    // Someone who never opened the settings keeps the usual ones.
    {
      id: "c",
      label: "eve",
      autopilot_on: true,
      follow_up_days: 3,
      style: "",
      style_by: null,
      about: "",
    },
  ]);
  const saved = await client.query("select user_id, time_zone, undo_seconds from preferences");
  expect(saved.rows).toEqual([{ user_id: "u", time_zone: "Asia/Kolkata", undo_seconds: 10 }]);
  // Old rules keep working for every mailbox.
  expect((await client.query("select mailbox_id from rule")).rows).toEqual([{ mailbox_id: null }]);
  // Recent open mail is read again, because it may hold an important notice.
  const again = await client.query("select id from thread where prepared_at is null");
  expect(again.rows).toEqual([{ id: "recent" }]);
  await client.close();
});
