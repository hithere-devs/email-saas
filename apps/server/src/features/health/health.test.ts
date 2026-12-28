import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../../app";
import { openEmbedded, useDatabase } from "../../db";
import {
  agentTask,
  followUp,
  heldMail,
  mailbox,
  message,
  neverWrite,
  outgoing,
  senderCheck,
  senderPause,
  thread,
  user,
} from "../../db/schema";
import { composeRaw } from "../../gmail/compose";
import { queueDraft, saveDraft, sendDue } from "../../mail/outbox";
import { updatePreferences } from "../../mail/preferences";
import type { OutgoingMail } from "../../mail/providers";
import { startRun } from "../followups/runs";
import { updateFeature } from "../settings";
import { lookAtDraft } from "./advice";
import { checkDomain, checkMailbox, type Dns, readResults } from "./check";
import { type Hours, type Limits, Slots } from "./limits";
import { addNever, allowAgain, fillFromFailures, listNever, onNeverList } from "./never";
import { optOutCode, readCode } from "./opt-out";
import { overview } from "./overview";
import { healthSettings } from "./settings";
import { goOn, watchFailures } from "./watch";

const handle = openEmbedded();
await handle.migrate();
useDatabase(handle);
const { db } = handle;
afterAll(() => handle.close());

const limits = (more: Partial<Limits> = {}): Limits => ({ ...healthSettings.parse({}), ...more });
const hours: Hours = { fromHour: 9, toHour: 17, weekdays: [1, 2, 3, 4, 5], timeZone: "UTC" };
const to = (address: string) => [{ name: "", address }];
const mail = (address = "a@x.example", mailboxId = "work") => ({ mailboxId, to: to(address) });

let left: OutgoingMail[] = [];
const go = () =>
  sendDue(
    db,
    () => ({ send: async (m) => void left.push(m) }),
    async () => {},
  );
const turn = (settings: Partial<Limits> = {}, on = true) =>
  updateFeature(db, "sam", "health", { on, settings });

/** One email in the queue. With a task it is automatic, without one the person wrote it. */
async function queue(address: string, taskId: string | null = "task") {
  const id = crypto.randomUUID();
  await saveDraft(db, "sam", {
    id,
    mailboxId: "work",
    to: to(address),
    cc: [],
    bcc: [],
    subject: "Hello",
    html: "<p>Hi there</p>",
    track: false,
  });
  if (taskId) await db.update(outgoing).set({ taskId }).where(eq(outgoing.id, id));
  await queueDraft(db, "sam", id);
  return id;
}
const rowOf = async (id: string) =>
  (await db.select().from(outgoing).where(eq(outgoing.id, id)))[0];

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  left = [];
  await db.delete(user);
  await db.insert(user).values([
    { id: "sam", name: "Sam", email: "sam@t.example" },
    { id: "eve", name: "Eve", email: "eve@t.example" },
  ]);
  const box = { provider: "sample" as const, name: "Sam", label: "Work" };
  await db.insert(mailbox).values([
    { ...box, id: "work", userId: "sam", address: "sam@s.example" },
    { ...box, id: "eves", userId: "eve", address: "eve@s.example" },
  ]);
  await db.insert(agentTask).values({ id: "task", userId: "sam", title: "Many" });
  await updatePreferences(db, "sam", {
    undoSeconds: 0,
    sendFromHour: 0,
    sendToHour: 24,
    sendWeekends: true,
  });
});

describe("building up", () => {
  const start = new Date("2027-01-04T08:00:00Z");
  const day = (d: Date) => d.toISOString().slice(0, 10);

  it("starts small, grows on days that were used, and stops at the top", () => {
    const slots = new Slots(
      [],
      limits({ startPerDay: 2, growPerDay: 2, topPerDay: 5, gapSeconds: 60, perDomain: 0 }),
      "UTC",
    );
    const times = Array.from({ length: 17 }, () => slots.take(mail(), start, hours));
    const perDay = [...new Set(times.map(day))].map(
      (d) => times.filter((t) => day(t) === d).length,
    );
    // Monday 2, Tuesday 4, Wednesday 5, Thursday 5, Friday the last one.
    expect(perDay).toEqual([2, 4, 5, 5, 1]);
    for (const [i, t] of times.entries()) {
      expect(t.getUTCHours()).toBeGreaterThanOrEqual(9);
      expect(t.getUTCHours()).toBeLessThan(17);
      if (i) expect(t.getTime()).toBeGreaterThan(times[i - 1]?.getTime() ?? 0);
    }
  });

  it("starts over after a month without any", () => {
    const at = (text: string) => ({ mailboxId: "work", domain: "x.example", at: new Date(text) });
    const rows = [at("2027-01-04T10:00:00Z"), at("2027-01-05T10:00:00Z")];
    const slots = new Slots(rows, limits({ startPerDay: 5, growPerDay: 5 }), "UTC");
    expect(slots.limit("work", "2027-01-06")).toBe(15);
    expect(slots.limit("work", "2027-03-06")).toBe(5);
    expect(slots.limit("other", "2027-01-06")).toBe(5);
  });

  it("has numbers of its own for one mailbox, and a limit for each receiving domain", () => {
    const own = { startPerDay: 1, growPerDay: 0, topPerDay: 1 };
    const slots = new Slots([], limits({ perDomain: 2, perMailbox: { home: own } }), "UTC");
    const home = [1, 2].map(() => day(slots.take(mail("a@x.example", "home"), start, hours)));
    expect(home).toEqual(["2027-01-04", "2027-01-05"]);
    const same = [1, 2, 3].map(() => day(slots.take(mail(), start, hours)));
    expect(same).toEqual(["2027-01-04", "2027-01-04", "2027-01-05"]);
    expect(day(slots.take(mail("b@y.example"), start, hours))).toBe("2027-01-04");
  });

  it("keeps some time between two, with some variation", () => {
    const random = [0, 1, 0.5];
    const slots = new Slots(
      [],
      limits({ buildUp: false, gapSeconds: 100, gapVariation: 50, perDomain: 0 }),
      "UTC",
      undefined,
      () => random.shift() ?? 0.5,
    );
    const nine = new Date("2027-01-04T09:00:00Z");
    // The first one takes the first random number too.
    const times = [1, 2, 3].map(() => slots.take(mail(), nine, hours).getTime());
    expect(times.map((t) => (t - nine.getTime()) / 1000)).toEqual([0, 150, 250]);
  });
});

describe("right before sending", () => {
  it("lets everything go while it is off", async () => {
    await addNever(db, "sam", [{ address: "a@x.example", why: "person" }]);
    await turn({ startPerDay: 1 }, false);
    await Promise.all(["a@x.example", "b@x.example", "c@x.example"].map((a) => queue(a)));
    await go();
    expect(left).toHaveLength(3);
  });

  it("moves what is over the limit to the next day, says why, and never touches mail by hand", async () => {
    await turn({ startPerDay: 1, growPerDay: 0, topPerDay: 1, gapSeconds: 0 });
    const both = [await queue("a@x.example"), await queue("b@y.example")];
    const byHand = await queue("c@z.example", null);
    await go();
    expect(left).toHaveLength(2);
    expect(await rowOf(byHand)).toMatchObject({ status: "sent" });
    const rows = await Promise.all(both.map(rowOf));
    expect(rows.map((r) => r?.status).sort()).toEqual(["queued", "sent"]);
    const moved = rows.find((r) => r?.status === "queued");
    expect(moved?.status).toBe("queued");
    expect(moved?.sendAt?.getTime()).toBeGreaterThan(Date.now());
    const [box] = await overview(db, "sam");
    expect(box?.held).toMatchObject([{ id: moved?.id, why: "day" }]);
    expect(box?.days?.[0]).toMatchObject({ used: 1, limit: 1 });
    expect(box?.days?.[1]).toMatchObject({ used: 1 });
    expect(await overview(db, "eve")).toHaveLength(1);
  });

  it("also limits mail by hand when the person wants that", async () => {
    await turn({ startPerDay: 1, topPerDay: 1, growPerDay: 0, gapSeconds: 0, limitByHand: true });
    await queue("a@x.example", null);
    await queue("b@y.example", null);
    await go();
    expect(left).toHaveLength(1);
  });

  it("leaves a gap between two", async () => {
    await turn({ gapSeconds: 600, gapVariation: 0 });
    await queue("a@x.example");
    await queue("b@y.example");
    await go();
    expect(left).toHaveLength(1);
    const [later] = await db.select().from(outgoing).where(eq(outgoing.status, "queued"));
    const wait = (later?.sendAt?.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(500_000);
    expect(wait).toBeLessThan(700_000);
  });

  it("never writes automatically to someone on the list, but lets the person do it", async () => {
    await turn();
    await addNever(db, "sam", [{ address: "@x.example", why: "person" }]);
    const auto = await queue("A@x.example");
    await queue("a@x.example", null);
    await go();
    expect(left).toHaveLength(1);
    expect(await rowOf(auto)).toMatchObject({
      status: "failed",
      error: "a@x.example is on your never write to list.",
    });
  });
});

describe("too many failures", () => {
  const failed = [
    {
      address: "a@x.example",
      state: "failed" as const,
      reason: "This address does not exist",
      at: "",
    },
  ];
  async function sent(total: number, bad: number, minutesAgo = 60) {
    const [t] = await db
      .insert(thread)
      .values({
        mailboxId: "work",
        subject: "S",
        people: [],
        lane: "read",
        lastMessageAt: new Date(),
      })
      .returning();
    await db.insert(message).values(
      Array.from({ length: total }, (_, i) => ({
        threadId: t?.id ?? "",
        subject: "S",
        from: { name: "Sam", address: "sam@s.example" },
        to: to("a@x.example"),
        sentAt: new Date(Date.now() - minutesAgo * 60_000 + i * 1000),
        outgoing: true,
        html: "",
        text: "",
        delivery: i < bad ? failed : [],
      })),
    );
  }

  it("pauses automatic mail until the person goes on, and gives it new times then", async () => {
    await turn({ failPercent: 10, failWindow: 20, gapSeconds: 0 });
    await sent(20, 2);
    await watchFailures(db, "sam", limits({ failPercent: 10, failWindow: 20 }));
    expect(await db.select().from(senderPause), "two are bad luck").toEqual([]);
    await sent(20, 4, 30);
    await watchFailures(db, "sam", limits({ failPercent: 10, failWindow: 20 }));
    expect((await overview(db, "sam"))[0]).toMatchObject({ state: "paused", pause: { failed: 4 } });
    const id = await queue("b@y.example");
    await go();
    expect(left).toEqual([]);
    expect(await db.select().from(heldMail)).toMatchObject([{ why: "paused" }]);
    await goOn(db, { id: "work", userId: "sam" }, limits({ gapSeconds: 0 }));
    expect((await rowOf(id))?.sendAt?.getTime()).toBeLessThan(Date.now() + 5000);
    await db.update(outgoing).set({ sendAt: new Date() });
    await go();
    expect(left).toHaveLength(1);
    // The old failures do not pause it again.
    await watchFailures(db, "sam", limits({ failPercent: 10, failWindow: 20 }));
    expect((await overview(db, "sam"))[0]?.pause).toBeNull();
  });

  it("only warns when that was chosen", async () => {
    await turn({ onFailures: "warn" });
    await sent(10, 5);
    await watchFailures(db, "sam", limits({ onFailures: "warn" }));
    await queue("b@y.example");
    await go();
    expect(left).toHaveLength(1);
    expect((await overview(db, "sam"))[0]).toMatchObject({
      state: "fix",
      pause: { state: "warned" },
    });
  });

  it("puts addresses that do not exist on the list, but not back after the person took them off", async () => {
    await turn();
    await sent(3, 1);
    const since = new Date(0);
    expect(await fillFromFailures(db, "sam", since)).toBe(1);
    expect(await onNeverList(db, "sam", ["A@x.example"])).toMatchObject([{ why: "failed" }]);
    expect(await onNeverList(db, "eve", ["a@x.example"])).toEqual([]);
    expect(await allowAgain(db, "eve", "a@x.example")).toBe(false);
    expect(await allowAgain(db, "sam", "a@x.example")).toBe(true);
    expect(await fillFromFailures(db, "sam", since)).toBe(0);
    expect(await listNever(db, "sam")).toEqual([]);
    await addNever(db, "sam", [{ address: "a@x.example", why: "opted_out" }]);
    expect(await listNever(db, "sam")).toHaveLength(1);
  });
});

describe("opting out", () => {
  const settings = { optOut: true, gapSeconds: 0 };
  const urlIn = (text: string) => text.match(/https:\/\/mail\.example(\/t\/out\/\S+)/)?.[1] ?? "";

  it("is added to mail to several people, one address each, and not to the copy that is kept", async () => {
    await turn(settings);
    await Promise.all(["a@x.example", "b@y.example", "c@z.example"].map((a) => queue(a)));
    await queue("d@z.example", null);
    await go();
    expect(left).toHaveLength(4);
    const many = left.filter((m) => m.headers);
    expect(many).toHaveLength(3);
    expect(new Set(many.map((m) => urlIn(m.text))).size).toBe(3);
    const [first] = many;
    expect(first?.html).toContain("let me know here</a>");
    const raw = (await composeRaw(first as OutgoingMail)).toString();
    expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(raw).toMatch(/List-Unsubscribe:\s+<https:/);
    const kept = await db.select().from(message);
    expect(kept.some((m) => m.html.includes("/t/out/"))).toBe(false);
  });

  it("leaves a single email alone unless every automatic one should have it", async () => {
    await turn(settings);
    await queue("a@x.example");
    await go();
    expect(left[0]?.headers).toBeUndefined();
    await turn({ optOutFor: "automatic" });
    await queue("b@y.example");
    await go();
    expect(left[1]?.headers).toBeDefined();
  });

  it("changes nothing when a program opens the link, and works with one click from a mail app", async () => {
    await turn();
    const path = `/t/out/${optOutCode("work", "A@x.example")}`;
    const opened = await app.request(path);
    expect(opened.status).toBe(200);
    expect(await opened.text()).toContain("Stop these emails from Sam?");
    expect((await app.request(path, { method: "HEAD" })).status).toBe(200);
    expect(await listNever(db, "sam")).toEqual([]);
    const done = await app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(done.status).toBe(200);
    expect(await listNever(db, "sam")).toMatchObject([
      { address: "a@x.example", why: "opted_out" },
    ]);
  });

  it("refuses a link that was not made here", async () => {
    const [data] = optOutCode("work", "a@x.example").split(".");
    const [, proof] = optOutCode("work", "b@x.example").split(".");
    expect(readCode(`${data}.${proof}`)).toBeNull();
    expect(readCode("x")).toBeNull();
    expect((await app.request(`/t/out/${data}.${proof}`, { method: "POST" })).status).toBe(404);
    expect(await db.select().from(neverWrite)).toEqual([]);
  });
});

it("ends a follow-up plan for someone on the list", async () => {
  await turn({ gapSeconds: 0 });
  await updateFeature(db, "sam", "followups", {
    on: true,
    settings: { mode: "send", fromHour: 0, toHour: 24, weekdays: [1, 2, 3, 4, 5, 6, 7] },
  });
  const id = await queue("a@x.example", null);
  await go();
  const threadId = (await rowOf(id))?.threadId ?? "";
  const steps = [
    { days: 1, when: "unanswered" as const, write: "fixed" as const, text: "Hi", subject: "" },
  ];
  const { savePlan } = await import("../followups/plans");
  const plan = await savePlan(db, "sam", { name: "P", steps });
  if (!plan) throw new Error("No plan");
  await startRun(db, "sam", { threadId, plan });
  await addNever(db, "sam", [{ address: "a@x.example", why: "opted_out" }]);
  const { followUpNext } = await import("../followups/work");
  await followUpNext(db, { now: new Date(Date.now() + 1.1 * 86_400_000) });
  expect(await db.select().from(followUp)).toMatchObject([
    { state: "finished", result: "blocked" },
  ]);
});

describe("the domain", () => {
  const dns = (records: Record<string, string[]>): Dns => {
    const get = async (key: string) => records[key] ?? [];
    return {
      txt: (n) => get(`txt ${n}`),
      mx: (n) => get(`mx ${n}`),
      a: (n) => get(`a ${n}`),
      cname: (n) => get(`cname ${n}`),
    };
  };
  const look = async (records: Record<string, string[]>, more = {}) => {
    const { checks } = await checkDomain(dns(records), {
      address: "sam@firm.example",
      provider: "gmail",
      blocklists: false,
      ...more,
    });
    return Object.fromEntries(checks.map((c) => [c.name, c]));
  };

  it("belongs to the mail service for addresses like gmail.com", async () => {
    const found = await checkDomain(dns({}), {
      address: "a@gmail.com",
      provider: "gmail",
      blocklists: true,
    });
    expect(found).toEqual({ domain: "gmail.com", handledBy: "Gmail", checks: [] });
  });

  it("gives the exact records when nothing is there", async () => {
    const found = await look({ "mx firm.example": ["aspmx.l.google.com"] });
    expect(found.spf).toMatchObject({
      state: "bad",
      record: { name: "firm.example", value: "v=spf1 include:_spf.google.com ~all" },
    });
    expect(found.dkim).toMatchObject({ state: "bad" });
    expect(found.dkim?.todo).toContain("Google Admin console");
    expect(found.dmarc?.record).toMatchObject({
      name: "_dmarc.firm.example",
      value: "v=DMARC1; p=none; rua=mailto:sam@firm.example",
    });
    expect(found.mx).toMatchObject({ state: "good" });
  });

  it("is content when everything is there", async () => {
    const found = await look({
      "mx firm.example": ["aspmx.l.google.com"],
      "txt firm.example": ["v=spf1 include:_spf.google.com ~all", "other"],
      "txt google._domainkey.firm.example": ["v=DKIM1; k=rsa; p=MIIB"],
      "txt _dmarc.firm.example": ["v=DMARC1; p=reject"],
    });
    expect(Object.values(found).map((c) => c.state)).toEqual(["good", "good", "good", "good"]);
  });

  it("corrects what is there and keeps the rest of it", async () => {
    const spf = async (...records: string[]) =>
      (await look({ "txt firm.example": records })).spf?.record?.value;
    expect(await spf("v=spf1 include:mailer.example -all")).toBe(
      "v=spf1 include:mailer.example include:_spf.google.com -all",
    );
    expect(
      await spf("v=spf1 include:_spf.google.com ~all", "v=spf1 include:mailer.example ~all"),
    ).toBe("v=spf1 include:_spf.google.com include:mailer.example ~all");
    expect(await spf("v=spf1 include:_spf.google.com +all")).toBe(
      "v=spf1 include:_spf.google.com ~all",
    );
  });

  it("follows a list to the lists it points to, and only guesses carefully", async () => {
    const found = await look({
      "txt firm.example": ["v=spf1 include:_spf.firm.example ~all"],
      "txt _spf.firm.example": ["v=spf1 include:_spf.google.com include:_spf.firm.example ~all"],
    });
    expect(found.spf).toMatchObject({ state: "good" });
    // Its mail arrives elsewhere, so nobody knows the name of the key.
    expect(found.dkim).toMatchObject({ state: "unknown" });
  });

  it("believes what a mail service said about a signature", async () => {
    const header =
      "mx.google.com; dkim=pass header.i=@firm.example header.s=google; spf=pass smtp.mailfrom=x@firm.example; dmarc=pass header.from=firm.example";
    expect(readResults(header, "firm.example")).toEqual({ dkim: true });
    expect(readResults(header, "other.example")).toEqual({ dkim: false });
    expect(readResults(header.replace("dkim=pass", "dkim=fail"), "firm.example")).toEqual({
      dkim: false,
    });
    expect((await look({}, { evidence: { dkim: true } })).dkim).toMatchObject({ state: "good" });
  });

  it("says unknown when a list does not answer this server", async () => {
    const refused = { "a dbltest.com.dbl.spamhaus.org": ["127.255.255.254"] };
    expect((await look(refused, { blocklists: true })).blocklists).toMatchObject({
      state: "unknown",
    });
    const answers = { "a dbltest.com.dbl.spamhaus.org": ["127.0.1.2"] };
    expect((await look(answers, { blocklists: true })).blocklists).toMatchObject({ state: "good" });
    const listed = { ...answers, "a firm.example.dbl.spamhaus.org": ["127.0.1.2"] };
    expect((await look(listed, { blocklists: true })).blocklists).toMatchObject({ state: "bad" });
  });

  it("keeps what it knew when DNS does not answer", async () => {
    await db.update(mailbox).set({ address: "sam@firm.example" }).where(eq(mailbox.id, "work"));
    const [box] = await db.select().from(mailbox).where(eq(mailbox.id, "work"));
    if (!box) throw new Error("No mailbox");
    await checkMailbox(db, box, limits(), {
      dns: dns({
        "txt firm.example": ["v=spf1 mx ~all"],
        "txt _dmarc.firm.example": ["v=DMARC1; p=none"],
      }),
    });
    const down = async () => {
      throw new Error("timeout");
    };
    await checkMailbox(db, box, limits(), { dns: { txt: down, mx: down, a: down, cname: down } });
    const [saved] = await db.select().from(senderCheck);
    expect(saved?.checks.find((c) => c.name === "spf")?.state).toBe("good");
  });
});

it("gives advice on a draft only when there is a reason", () => {
  const about = (subject: string, html: string) =>
    lookAtDraft({ subject, html }).map((a) => a.about);
  expect(about("Lunch on Friday?", "<p>Hi Maya, are you free? NASA and ESA say hi!</p>")).toEqual(
    [],
  );
  expect(
    about("GREAT OFFER", '<p><a href="https://evil.example/x">www.bank.example</a></p>'),
  ).toEqual(["mismatch", "subject"]);
  expect(about("Hi", '<img src="cid:a">')).toEqual(["pictures"]);
  const link = '<a href="https://a.example/1">one</a> ';
  expect(about("Hi", `<p>${link.repeat(6)}</p>`)).toEqual(["links"]);
  // The signature is not what was written.
  expect(about("Hi", `<p>Ok</p><div data-signature>${link.repeat(9)}</div>`)).toEqual([]);
  expect(about("Act now!!", "<p>Click here. Guaranteed.</p>")).toEqual(["subject", "words"]);
});
