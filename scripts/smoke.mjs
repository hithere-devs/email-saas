// Walks through a running install the way a new user would.
// Usage: node scripts/smoke.mjs http://localhost:3000   (needs SAMPLE_MAILBOX=1)
import assert from "node:assert/strict";

const base = process.argv[2] ?? "http://localhost:3000";
let cookie = "";

async function call(path, input, method = "GET") {
  const meta =
    input && Object.keys(input).includes("sendAt") ? { values: { sendAt: ["Date"] } } : undefined;
  const body = JSON.stringify({ json: input ?? null, meta });
  const response = await fetch(
    `${base}/api/trpc/${path}${method === "GET" && input ? `?input=${encodeURIComponent(body)}` : ""}`,
    {
      method,
      headers: { cookie, origin: base, "content-type": "application/json" },
      body: method === "POST" ? body : undefined,
    },
  );
  const json = await response.json();
  assert.ok(response.ok, `${path}: ${JSON.stringify(json)}`);
  return json.result.data.json;
}
async function until(what, check) {
  for (let i = 0; i < 40; i++) {
    const found = await check();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Gave up waiting for ${what}.`);
}

await until("the server", () =>
  fetch(`${base}/api/health`).then(
    (r) => r.ok,
    () => false,
  ),
);

const page = await fetch(`${base}/mail/reply`);
assert.match(await page.text(), /<div id="root">/);
assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'self'/);

const signUp = await fetch(`${base}/api/auth/sign-up/email`, {
  method: "POST",
  headers: { origin: base, "content-type": "application/json" },
  body: JSON.stringify({
    name: "Smoke Test",
    email: `smoke-${Date.now()}@test.example`,
    password: crypto.randomUUID(),
  }),
});
assert.equal(signUp.status, 200, await signUp.text());
cookie = signUp.headers
  .getSetCookie()
  .map((c) => c.split(";")[0])
  .join("; ");

const { id: mailboxId } = await call("addSampleMailbox", undefined, "POST");
const counts = await call("counts");
assert.equal(counts.reply.total, 4);
assert.equal((await call("today")).decisions[0].ask, "Approve the $10,500 budget");
const waiting = await call("threads", { view: "waiting" });
assert.ok(
  waiting.threads.some((t) => t.seenAt),
  "tracked mail shows as seen",
);
const [hit] = await call("search", { query: "lisb" });
assert.equal(hit.subject, "Your trip to Lisbon is booked");

const { threads } = await call("threads", { view: "reply" });
const id = crypto.randomUUID();
await call(
  "saveDraft",
  {
    id,
    mailboxId,
    threadId: threads[0].id,
    to: threads[0].people.slice(0, 1),
    cc: [],
    bcc: [],
    subject: "Re: smoke",
    html: '<p>Approved, see <a href="https://a.example">this</a>.</p>',
    track: true,
  },
  "POST",
);
await call("send", { id, sendAt: new Date(Date.now() - 1000).toISOString() }, "POST");
const sent = await until("the reply to be sent", async () => {
  const thread = await call("thread", { id: threads[0].id });
  return thread.status === "done" && thread;
});
assert.equal(sent.messages.at(-1).tracking.opens, 0);

// Autopilot, without an AI model: a sender rule files new mail and can be undone.
const today = await call("today");
assert.equal(today.decisions.length, 3);
assert.ok(today.decisions[0].choices.length >= 2);
assert.equal(today.followUps[0].choices[0].label, "Send a nudge");
assert.ok((await call("contacts")).some((c) => c.address === "omar@northwind.example"));
await call(
  "saveRule",
  {
    text: "Mark mail from Ines done",
    fromAddress: "ines@fjordworks.example",
    action: { status: "done" },
    applyTo: [],
  },
  "POST",
);
const { threadId } = await call("receiveSample", undefined, "POST");
assert.equal((await call("thread", { id: threadId })).status, "done");
const { activity } = await call("autopilot");
await call("undoActivity", { id: activity[0].id }, "POST");
assert.equal((await call("thread", { id: threadId })).status, "inbox");
const queued = await call("answer", { threadId, text: "The first one, please." }, "POST");
assert.equal((await call("unsend", { id: queued.id }, "POST")).status, "draft");

await call("removeMailbox", { id: mailboxId }, "POST");
assert.deepEqual(await call("mailboxes"), []);
console.log("Everything works.");
