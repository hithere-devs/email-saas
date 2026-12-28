import { Resolver } from "node:dns/promises";
import { and, desc, eq, gt, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { type Check, mailbox, message, senderCheck, thread } from "../../db/schema";
import type { GmailMessage } from "../../gmail/client";
import { gmailFor } from "../../gmail/connect";
import { tell } from "../phone/tell";
import type { FeatureSettings } from "../settings";
import { domainOf } from "./limits";

/*
 * Whether mail services can tell that mail from a domain is real. Everything here is public: it is
 * read from DNS, the way every mail service reads it.
 */

export type Dns = {
  txt: (name: string) => Promise<string[]>;
  mx: (name: string) => Promise<string[]>;
  a: (name: string) => Promise<string[]>;
  cname: (name: string) => Promise<string[]>;
};
/** Nothing there is an answer. A server that does not answer is not, so that is passed on. */
const orNone = async <T>(ask: Promise<T[]>): Promise<T[]> => {
  try {
    return await ask;
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === "ENODATA" || code === "ENOTFOUND") return [];
    throw error;
  }
};
export function realDns(): Dns {
  const resolver = new Resolver({ timeout: 4000, tries: 2 });
  return {
    txt: async (name) => (await orNone(resolver.resolveTxt(name))).map((parts) => parts.join("")),
    mx: async (name) =>
      (await orNone(resolver.resolveMx(name)))
        .sort((a, b) => a.priority - b.priority)
        .map((r) => r.exchange.toLowerCase().replace(/\.$/, "")),
    a: (name) => orNone(resolver.resolve4(name)),
    cname: (name) => orNone(resolver.resolveCname(name)),
  };
}

/** Addresses that belong to the mail service itself. Nobody else can change anything there. */
const services: [RegExp, string][] = [
  [/^(gmail|googlemail)\.com$/, "Gmail"],
  [/^(outlook|hotmail|live|msn)\.[a-z.]+$/, "Outlook"],
  [/^(icloud|me|mac)\.com$/, "iCloud"],
  [/^(yahoo|ymail|rocketmail)\.[a-z.]+$/, "Yahoo"],
  [/^(proton|protonmail|pm)\.(me|com|ch)$/, "Proton"],
  [/^(aol\.com|gmx\.[a-z]+|web\.de|zoho\.com|fastmail\.(com|fm)|hey\.com)$/, "the mail service"],
];
export const serviceOf = (domain: string) =>
  services.find(([pattern]) => pattern.test(domain))?.[1] ?? null;

type Sender = { name: string; spf: string; selectors: string[]; dkim: string };
/** Who sends the mail of a domain, going by where it receives it. */
const senders: [RegExp, Sender][] = [
  [
    /(^|\.)(google|googlemail)\.com$/,
    {
      name: "Google Workspace",
      spf: "include:_spf.google.com",
      selectors: ["google"],
      dkim: "In the Google Admin console, go to Apps, Google Workspace, Gmail, Authenticate email. It makes the record for you. Add it at your DNS under the name it shows there, then press Start authentication.",
    },
  ],
  [
    /\.protection\.outlook\.com$/,
    {
      name: "Microsoft 365",
      spf: "include:spf.protection.outlook.com",
      selectors: ["selector1", "selector2"],
      dkim: "In the Microsoft Defender portal, go to Email authentication settings, DKIM, and choose your domain. It shows two CNAME records to add at your DNS.",
    },
  ],
  [
    /\.zoho\.[a-z.]+$/,
    {
      name: "Zoho",
      spf: "include:zohomail.com",
      selectors: ["zoho", "zmail"],
      dkim: "In the Zoho Mail admin console, open your domain, Email configuration, DKIM, and add the record it makes for you.",
    },
  ],
  [
    /\.messagingengine\.com$/,
    {
      name: "Fastmail",
      spf: "include:spf.messagingengine.com",
      selectors: ["fm1", "fm2", "fm3"],
      dkim: "In Fastmail, go to Settings, Domains, and add the three CNAME records it shows.",
    },
  ],
  [
    /\.protonmail\.ch$/,
    {
      name: "Proton",
      spf: "include:_spf.protonmail.ch",
      selectors: ["protonmail", "protonmail2", "protonmail3"],
      dkim: "In Proton Mail, go to Settings, Domain names, DKIM, and add the three CNAME records it shows.",
    },
  ],
];
const usualSelectors = [
  "google",
  "selector1",
  "selector2",
  "default",
  "dkim",
  "mail",
  "k1",
  "s1",
  "s2",
  "fm1",
  "zoho",
  "protonmail",
];

/** Runs one part on its own, so a DNS server that does not answer leaves the others alone. */
async function part(name: Check["name"], look: () => Promise<Check>): Promise<Check> {
  try {
    return await look();
  } catch {
    return {
      name,
      state: "unknown",
      text: "The DNS server did not answer. It is tried again later.",
    };
  }
}

/** Whether a list names a sender, also through the other lists it points to. Ten is the limit of SPF. */
async function namesSender(dns: Dns, record: string, wanted: string) {
  const waiting = [record];
  const seen = new Set<string>();
  while (waiting.length && seen.size < 10) {
    const list = waiting.shift()?.toLowerCase() ?? "";
    if (list.includes(wanted)) return true;
    for (const [, name = ""] of list.matchAll(/(?:include:|redirect=)([^\s]+)/g)) {
      if (seen.has(name) || /[%{]/.test(name)) continue;
      seen.add(name);
      waiting.push(...(await dns.txt(name)).filter((r) => /^v=spf1(\s|$)/i.test(r)));
    }
  }
  return false;
}

async function spfCheck(
  dns: Dns,
  records: string[],
  domain: string,
  sender: Sender | null,
): Promise<Check> {
  const name = "spf" as const;
  const found = records.filter((r) => /^v=spf1(\s|$)/i.test(r));
  const wanted = sender?.spf ?? "mx";
  if (!found.length)
    return {
      name,
      state: "bad",
      text: "There is no list of who may send mail for this domain, so mail services can't tell your mail from a fake.",
      record: { type: "TXT", name: domain, value: `v=spf1 ${wanted} ~all` },
    };
  if (found.length > 1)
    return {
      name,
      state: "bad",
      text: "There are two lists of who may send for this domain. Mail services then ignore both. Keep one of them, with everything in it.",
      record: { type: "TXT", name: domain, value: merged(found) },
    };
  const [record = ""] = found;
  if (/\s\+?all\b/i.test(record) && !/[~?-]all\b/i.test(record))
    return {
      name,
      state: "bad",
      text: "The list lets anyone in the world send as you.",
      record: { type: "TXT", name: domain, value: record.replace(/\s\+?all\b/i, " ~all") },
    };
  if (sender && !(await namesSender(dns, record, sender.spf)))
    return {
      name,
      state: "bad",
      text: `The list does not include ${sender.name}, which sends your mail.`,
      record: { type: "TXT", name: domain, value: withPart(record, sender.spf) },
    };
  return {
    name,
    state: "good",
    text: sender ? `${sender.name} may send for you.` : "There is a list of who may send for you.",
  };
}
const withPart = (record: string, more: string) =>
  /\s[~?+-]?all\b/i.test(record)
    ? record.replace(/(\s[~?+-]?all\b)/i, ` ${more}$1`)
    : `${record} ${more} ~all`;
const merged = (records: string[]) => {
  const parts = records
    .flatMap((r) => r.split(/\s+/).slice(1))
    .filter((p) => !/^[~?+-]?all$/i.test(p));
  return `v=spf1 ${[...new Set(parts)].join(" ")} ~all`;
};

function dmarcCheck(record: string | undefined, domain: string, address: string): Check {
  const name = "dmarc" as const;
  if (!record)
    return {
      name,
      state: "bad",
      text: "Nothing tells mail services what to do with mail that pretends to be from you. Gmail and Yahoo want this from everyone who writes to many people.",
      record: {
        type: "TXT",
        name: `_dmarc.${domain}`,
        value: `v=DMARC1; p=none; rua=mailto:${address}`,
      },
    };
  const policy = record.match(/\bp\s*=\s*(none|quarantine|reject)/i)?.[1]?.toLowerCase();
  if (!policy)
    return {
      name,
      state: "bad",
      text: "There is a rule for fake mail, but it has a mistake in it.",
      record: {
        type: "TXT",
        name: `_dmarc.${domain}`,
        value: `v=DMARC1; p=none; rua=mailto:${address}`,
      },
    };
  return policy === "none"
    ? {
        name,
        state: "good",
        text: "It is there. For now it only watches. Once everything else is right, you can ask for fake mail to go to spam.",
        record: {
          type: "TXT",
          name: `_dmarc.${domain}`,
          value: record.replace(/\bp\s*=\s*none/i, "p=quarantine"),
        },
      }
    : {
        name,
        state: "good",
        text:
          policy === "reject"
            ? "Mail that pretends to be from you is refused."
            : "Mail that pretends to be from you goes to spam.",
      };
}

export type Evidence = { dkim: boolean };
/** Reads what a mail service said about mail from this domain that it received. */
export function readResults(header: string, domain: string): Evidence {
  const passed = [...header.matchAll(/\bdkim=pass\b([^;]*)/gi)].map(([, rest = ""]) => rest);
  return {
    dkim: passed.some((rest) =>
      [...rest.matchAll(/header\.(?:i|d)=@?([\w.-]+)/gi)].some(([, signed = ""]) => {
        const by = signed.toLowerCase();
        return domain === by || domain.endsWith(`.${by}`) || by.endsWith(`.${domain}`);
      }),
    ),
  };
}

/** Mail from the same domain that came in here, such as from a colleague, proves how it is signed. */
async function evidenceFor(
  db: Db,
  userId: string,
  domain: string,
  fetchMail: (box: typeof mailbox.$inferSelect, id: string) => Promise<GmailMessage>,
): Promise<Evidence | null> {
  const rows = await db
    .select({ externalId: message.externalId, box: mailbox })
    .from(message)
    .innerJoin(thread, eq(thread.id, message.threadId))
    .innerJoin(mailbox, eq(mailbox.id, thread.mailboxId))
    .where(
      and(
        eq(mailbox.userId, userId),
        eq(mailbox.provider, "gmail"),
        eq(mailbox.syncState, "ready"),
        eq(message.outgoing, false),
        isNotNull(message.externalId),
        gt(message.sentAt, new Date(Date.now() - 60 * 86_400_000)),
        sql`lower("message"."from" ->> 'address') like ${`%@${domain.replace(/[%_\\]/g, "\\$&")}`}`,
      ),
    )
    .orderBy(desc(message.sentAt))
    .limit(3);
  let seen = false;
  for (const { box, externalId } of rows) {
    const mail = await fetchMail(box, externalId ?? "").catch(() => null);
    const headers = mail?.payload?.headers?.filter(
      (h) => h.name.toLowerCase() === "authentication-results",
    );
    if (!headers?.length) continue;
    seen = true;
    if (headers.some((h) => readResults(h.value, domain).dkim)) return { dkim: true };
  }
  return seen ? { dkim: false } : null;
}

async function dkimCheck(
  dns: Dns,
  domain: string,
  sender: Sender | null,
  /** The domain itself says who handles its mail. Otherwise it is only a good guess. */
  known: boolean,
  evidence: Evidence | null,
): Promise<Check> {
  const name = "dkim" as const;
  if (evidence?.dkim)
    return {
      name,
      state: "good",
      text: "Your mail is signed. Mail from this domain that came in here proves it.",
    };
  const selectors = [...new Set([...(sender?.selectors ?? []), ...usualSelectors])];
  const found = await Promise.all(
    selectors.map(async (selector) => {
      const at = `${selector}._domainkey.${domain}`;
      const records = await dns.txt(at);
      // An empty key means that it was withdrawn.
      return records.some((r) => /\bp=[A-Za-z0-9+/]/.test(r.replace(/\s/g, ""))) ? selector : null;
    }),
  );
  const mine = found.find((s) => s && sender?.selectors.includes(s)) ?? found.find(Boolean);
  if (mine && (!sender || sender.selectors.includes(mine)))
    return { name, state: "good", text: "There is a key that your mail is signed with." };
  const todo =
    sender?.dkim ?? "Your mail service makes this record. Look for DKIM in its settings.";
  if (evidence)
    return {
      name,
      state: "bad",
      text: "Your mail is not signed, so nobody can tell whether it was changed or faked on the way.",
      todo,
    };
  if (sender && known)
    return {
      name,
      state: "bad",
      text: `No key was found where ${sender.name} usually puts it, so your mail is probably not signed. Then nobody can tell whether it was faked on the way.`,
      todo,
    };
  return {
    name,
    state: "unknown",
    text: "No key was found under the usual names. It may have another one.",
    todo,
  };
}

/** Public lists of domains that send spam. Each has an entry for testing, which shows if it answers us. */
const lists = [
  { name: "Spamhaus", zone: "dbl.spamhaus.org", test: "dbltest.com", listed: /^127\.0\.1\./ },
  { name: "SURBL", zone: "multi.surbl.org", test: "test.surbl.org", listed: /^127\.0\.0\.(?!1$)/ },
  { name: "URIBL", zone: "multi.uribl.com", test: "test.uribl.com", listed: /^127\.0\.0\.(?!1$)/ },
];
async function blocklistCheck(dns: Dns, domain: string): Promise<Check> {
  const name = "blocklists" as const;
  const answers = await Promise.all(
    lists.map(async ({ name: list, zone, test, listed }) => {
      try {
        const known = await dns.a(`${test}.${zone}`);
        // These lists turn many DNS servers away, and then their silence means nothing.
        if (!known.some((ip) => listed.test(ip))) return { list, state: "unknown" as const };
        const found = await dns.a(`${domain}.${zone}`);
        return {
          list,
          state: found.some((ip) => listed.test(ip)) ? ("on" as const) : ("off" as const),
        };
      } catch {
        return { list, state: "unknown" as const };
      }
    }),
  );
  const on = answers.filter((a) => a.state === "on").map((a) => a.list);
  const off = answers.filter((a) => a.state === "off").map((a) => a.list);
  const silent = answers.filter((a) => a.state === "unknown").map((a) => a.list);
  const unknown = silent.length ? ` ${silent.join(" and ")} did not tell.` : "";
  if (on.length)
    return {
      name,
      state: "bad",
      text: `This domain is on the spam list of ${on.join(" and ")}.${unknown}`,
      todo: "Stop sending to people who did not ask for it, then ask the list on its website to take the domain off.",
    };
  if (!off.length)
    return {
      name,
      state: "unknown",
      text: "Unknown. The lists don't answer the DNS server this app uses, so nothing can be said either way.",
    };
  return { name, state: "good", text: `Not on the list of ${off.join(" and ")}.${unknown}` };
}

type Options = {
  address: string;
  provider: string;
  blocklists: boolean;
  evidence?: Evidence | null;
};
export async function checkDomain(
  dns: Dns,
  { address, provider, blocklists, evidence = null }: Options,
): Promise<{ domain: string; handledBy: string | null; checks: Check[] }> {
  const domain = domainOf(address);
  const handledBy = serviceOf(domain);
  if (handledBy) return { domain, handledBy, checks: [] };
  const mx = await dns.mx(domain).catch(() => null);
  const named = senders.find(([pattern]) => mx?.some((host) => pattern.test(host)))?.[1];
  const sender =
    named ??
    // Mail can arrive elsewhere, but it leaves through the service the mailbox is connected with.
    (provider === "gmail" ? senders[0]?.[1] : provider === "outlook" ? senders[1]?.[1] : null) ??
    null;
  const checks = await Promise.all([
    part("spf", async () => spfCheck(dns, await dns.txt(domain), domain, sender)),
    part("dkim", () => dkimCheck(dns, domain, sender, Boolean(named), evidence)),
    part("dmarc", async () => {
      // A part of a domain follows the rule of the whole one.
      const parts = domain.split(".");
      const names = parts.slice(0, -1).map((_, i) => parts.slice(i).join("."));
      for (const name of names) {
        const record = (await dns.txt(`_dmarc.${name}`)).find((r) => /^v=DMARC1/i.test(r));
        if (record) return dmarcCheck(record, name, address);
      }
      return dmarcCheck(undefined, domain, address);
    }),
    part("mx", async (): Promise<Check> => {
      if (!mx) throw new Error("No answer");
      return mx.length
        ? { name: "mx", state: "good", text: "Answers to your mail can arrive." }
        : {
            name: "mx",
            state: "bad",
            text: "This domain has no mail server, so answers can't reach you, and many services don't trust mail from it.",
            ...(sender?.name === "Google Workspace"
              ? { record: { type: "MX" as const, name: domain, value: "1 smtp.google.com" } }
              : { todo: "Your mail service shows the MX record for your domain in its settings." }),
          };
    }),
    ...(blocklists ? [part("blocklists", () => blocklistCheck(dns, domain))] : []),
  ]);
  return { domain, handledBy: null, checks };
}

type Deps = { dns?: Dns; fetchMail?: Parameters<typeof evidenceFor>[3]; now?: Date };
const names = { spf: "SPF", dkim: "DKIM", dmarc: "DMARC", mx: "MX", blocklists: "a spam list" };

/** Looks at the domain of one mailbox, keeps the result, and tells when something broke. */
export async function checkMailbox(
  db: Db,
  box: typeof mailbox.$inferSelect,
  settings: FeatureSettings<"health">,
  { dns = realDns(), fetchMail, now = new Date() }: Deps = {},
) {
  const domain = domainOf(box.address);
  const evidence = serviceOf(domain)
    ? null
    : await evidenceFor(db, box.userId, domain, fetchMail ?? ((b, id) => gmailFor(b).message(id)));
  const result = await checkDomain(dns, {
    address: box.address,
    provider: box.provider,
    blocklists: settings.blocklists,
    evidence,
  });
  const [before] = await db.select().from(senderCheck).where(eq(senderCheck.mailboxId, box.id));
  // No answer this time does not undo what was known.
  const checks = result.checks.map((check) => {
    const known =
      before?.domain === result.domain && before.checks.find((c) => c.name === check.name);
    return check.state === "unknown" && known && /did not answer/.test(check.text) ? known : check;
  });
  const values = { ...result, checks, checkedAt: now };
  await db
    .insert(senderCheck)
    .values({ mailboxId: box.id, ...values })
    .onConflictDoUpdate({ target: senderCheck.mailboxId, set: values });
  const broken = checks.filter(
    (check) =>
      check.state === "bad" &&
      before?.domain === result.domain &&
      before.checks.some((c) => c.name === check.name && c.state === "good"),
  );
  if (broken.length && settings.tellWhenBroken)
    await tell(db, box.userId, {
      kind: "health",
      title: `Something changed for ${result.domain}`,
      body: broken.map((c) => `${names[c.name]}: ${c.text}`).join(" "),
      url: "/mail/health",
      tag: `health-${box.id}`,
    });
  return values;
}

/** Mailboxes whose last look is too long ago. Sample mail has made-up domains. */
export const dueForCheck = (db: Db, userId: string, before: Date) =>
  db
    .select({ box: mailbox })
    .from(mailbox)
    .leftJoin(senderCheck, eq(senderCheck.mailboxId, mailbox.id))
    .where(
      and(
        eq(mailbox.userId, userId),
        ne(mailbox.provider, "sample"),
        or(isNull(senderCheck.mailboxId), lt(senderCheck.checkedAt, before)),
      ),
    )
    .limit(5);
