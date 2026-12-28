/*
 * The tracking relay. Mail apps ask it for an invisible picture, or are sent on to a link. It keeps
 * the time and the kind of program that asked, until the mail server picks that up.
 *
 * It knows no mail, no addresses and no names: only random codes. Codes and link targets carry a
 * signature, so it stores nothing it was not meant to, and sends nobody to places that were not in a
 * sent email. It needs no packages. CommonJS, because AWS runs it from inside the template.
 */
const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");

const PIXEL = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const KEEP_DAYS = 30;
/** Hits are written side by side, so the newest seconds may still be out of order. */
const SETTLE_MS = 5000;
const PAGE = 500;

const sign = (secret, text) => createHmac("sha256", secret).update(text).digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

/** The last 8 of the 24 bytes prove that the code was made with our secret. */
function known(secret, token) {
  const bytes = Buffer.from(token, "base64url");
  return (
    bytes.length === 24 &&
    same(sign(secret, bytes.subarray(0, 16)).subarray(0, 8), bytes.subarray(16))
  );
}
function target(secret, token, index, query) {
  const url = Buffer.from(query.get("u") ?? "", "base64url").toString("utf8");
  const expected = sign(secret, `${token}\n${index}\n${url}`).toString("base64url").slice(0, 22);
  return /^https?:\/\//i.test(url) && same(Buffer.from(expected), Buffer.from(query.get("s") ?? ""))
    ? url
    : null;
}

/** `store` has add(key, hit) and list(after, before, limit), both in the order of the keys. */
function createRelay({ secret, store, now = () => Date.now() }) {
  if (!secret || secret.length < 32) throw new Error("RELAY_SECRET needs at least 32 characters.");
  const key = (time) => String(time).padStart(15, "0");
  const keep = async (token, link, agent) => {
    const time = now();
    const hit = { token, link, at: time, agent: String(agent ?? "").slice(0, 300) };
    // Readers get their picture or page, whether it was counted or not.
    await store
      .add(
        `${key(time)}-${randomBytes(6).toString("hex")}`,
        hit,
        Math.floor(time / 1000) + KEEP_DAYS * 86400,
      )
      .catch((error) => console.error("A hit was not kept:", error.name));
  };
  const quiet = {
    "Cache-Control": "no-store, max-age=0",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
  };
  const gone = {
    status: 404,
    headers: { ...quiet, "Content-Type": "text/plain" },
    body: "This link no longer works.",
  };

  return async function handle({ method, path, query, headers }) {
    if (path === "/hits") {
      const given = Buffer.from(headers.authorization ?? "");
      if (method !== "GET" || !same(given, Buffer.from(`Bearer ${secret}`)))
        return { ...gone, status: 401, body: "" };
      const found = await store.list(query.get("after") ?? "", key(now() - SETTLE_MS), PAGE);
      return {
        status: 200,
        headers: { ...quiet, "Content-Type": "application/json" },
        body: JSON.stringify({ hits: found, more: found.length === PAGE }),
      };
    }
    const [, token, what] = path.match(/^\/t\/([\w-]{32})\/(open\.gif|\d{1,4})$/) ?? [];
    if (!token || (method !== "GET" && method !== "HEAD")) return gone;
    // Checkers look with HEAD first. That is nobody reading.
    const counts = method === "GET" && known(secret, token);
    if (what === "open.gif") {
      if (counts) await keep(token, null, headers["user-agent"]);
      return {
        status: 200,
        headers: {
          ...quiet,
          "Content-Type": "image/gif",
          "Cross-Origin-Resource-Policy": "cross-origin",
        },
        body: PIXEL,
        base64: true,
      };
    }
    const url = target(secret, token, what, query);
    if (!url) return gone;
    if (counts) await keep(token, Number(what), headers["user-agent"]);
    return { status: 302, headers: { ...quiet, Location: url }, body: "" };
  };
}

/** Amazon's database. It removes old hits by itself. */
function dynamo(table) {
  const { DynamoDBClient, PutItemCommand, QueryCommand } = require("@aws-sdk/client-dynamodb");
  const client = new DynamoDBClient({});
  return {
    add: (id, hit, gone) =>
      client.send(
        new PutItemCommand({
          TableName: table,
          Item: {
            kind: { S: "hit" },
            id: { S: id },
            hit: { S: JSON.stringify(hit) },
            gone: { N: String(gone) },
          },
        }),
      ),
    list: async (after, before, limit) => {
      if (`${after}!` > before) return [];
      const { Items = [] } = await client.send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: "kind = :kind and id between :after and :before",
          // The smallest text that comes after the last one that was read.
          ExpressionAttributeValues: {
            ":kind": { S: "hit" },
            ":after": { S: `${after}!` },
            ":before": { S: before },
          },
          Limit: limit,
        }),
      );
      return Items.map((item) => ({ id: item.id.S, ...JSON.parse(item.hit.S) }));
    },
  };
}

let relay;
exports.createRelay = createRelay;
exports.handler = async (event) => {
  relay ??= createRelay({
    secret: process.env.RELAY_SECRET,
    store: dynamo(process.env.RELAY_TABLE),
  });
  const answer = await relay({
    method: event.requestContext.http.method,
    path: event.rawPath,
    query: new URLSearchParams(event.rawQueryString ?? ""),
    headers: event.headers ?? {},
  });
  return {
    statusCode: answer.status,
    headers: answer.headers,
    body: answer.body,
    isBase64Encoded: answer.base64 === true,
  };
};
