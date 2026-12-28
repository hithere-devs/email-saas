import { resolveMx, resolveSrv } from "node:dns/promises";
import { guardedFetchText } from "guarded-fetch";
import type { Server, Servers } from "../../db/schema";
import { domainOf, type Preset, presetBehind, presetFor } from "./presets";

/*
 * Finds the settings of a mail service from an address, the way other mail apps do: known services
 * first, then what the domain says about itself, then the public list that Thunderbird keeps.
 * Only the domain is ever asked about, never the whole address.
 */

export type Found = {
  name: string;
  servers: Servers | null;
  /** What to type as the name to sign in with, when it is not the whole address. */
  login: string;
  help: Preset["help"] | null;
  instead: Preset["instead"] | null;
  savesSent: boolean;
};
export type Lookups = {
  text: (url: string) => Promise<string>;
  srv: (name: string) => Promise<{ name: string; port: number; priority: number }[]>;
  mx: (name: string) => Promise<{ exchange: string; priority: number }[]>;
};
const real: Lookups = {
  text: (url) => guardedFetchText(url, { timeoutMs: 6000, maxResponseBytes: 200_000 }),
  srv: resolveSrv,
  mx: resolveMx,
};

const inTag = (xml: string, tag: string) =>
  xml
    .match(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, "i"))?.[1]
    ?.replaceAll("&amp;", "&")
    .trim() ?? "";

/** Reads the form that Thunderbird invented and most services publish. Plain connections are skipped. */
export function readAutoconfig(xml: string, address: string) {
  const [local = "", domain = ""] = address.split("@");
  const fill = (text: string) =>
    text
      .replaceAll("%EMAILADDRESS%", address)
      .replaceAll("%EMAILLOCALPART%", local)
      .replaceAll("%EMAILDOMAIN%", domain);
  const pick = (kind: string, type: string) => {
    const all = [
      ...xml.matchAll(
        new RegExp(`<${kind}\\s[^>]*type="${type}"[^>]*>([\\s\\S]*?)</${kind}>`, "gi"),
      ),
    ];
    const usable = all.flatMap(([, inner = ""]) => {
      const host = fill(inTag(inner, "hostname")).toLowerCase();
      const port = Number(inTag(inner, "port"));
      const socket = inTag(inner, "socketType").toUpperCase();
      const safe = socket === "SSL" || socket === "STARTTLS";
      if (!host || !port || !safe) return [];
      const server: Server = { host, port, tls: socket === "SSL" ? "tls" : "starttls" };
      return [{ server, login: fill(inTag(inner, "username")) }];
    });
    return usable.find((s) => s.server.tls === "tls") ?? usable[0] ?? null;
  };
  const imap = pick("incomingServer", "imap");
  const smtp = pick("outgoingServer", "smtp");
  if (!imap || !smtp) return null;
  return {
    name: fill(inTag(xml, "displayShortName") || inTag(xml, "displayName")).slice(0, 40),
    login: imap.login || address,
    servers: { imap: imap.server, smtp: smtp.server },
  };
}

const first = async <T>(tries: (() => Promise<T | null>)[]) => {
  const answers = await Promise.all(tries.map((run) => run().catch(() => null)));
  return answers.find((answer) => answer !== null) ?? null;
};

const from = (preset: Preset, address: string): Found => ({
  name: preset.name,
  servers: preset.servers ?? null,
  login: preset.login === "name" ? (address.split("@")[0] ?? address) : address,
  help: preset.help ?? null,
  instead: preset.instead ?? null,
  savesSent: preset.savesSent ?? false,
});

export async function findService(address: string, look: Lookups = real): Promise<Found | null> {
  const domain = domainOf(address);
  const known = presetFor(address);
  if (known) return from(known, address);

  const records = await look.mx(domain).catch(() => []);
  const [mx] = records.sort((a, b) => a.priority - b.priority);
  const hosted = mx && presetBehind(mx.exchange);
  if (hosted) return from(hosted, address);

  const srv = async (service: string) => {
    const [best] = (await look.srv(`_${service}._tcp.${domain}`))
      .filter((r) => r.name && r.name !== "." && r.port)
      .sort((a, b) => a.priority - b.priority);
    return best ? { host: best.name.toLowerCase(), port: best.port } : null;
  };
  const xml = (url: string) => async () => readAutoconfig(await look.text(url), address);
  const answer = await first([
    xml(`https://autoconfig.${domain}/mail/config-v1.1.xml`),
    xml(`https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`),
    xml(`https://autoconfig.thunderbird.net/v1.1/${domain}`),
    async () => {
      const [imaps, smtps, submission] = await Promise.all(
        ["imaps", "submissions", "submission"].map((name) => srv(name).catch(() => null)),
      );
      const smtp = smtps
        ? { ...smtps, tls: "tls" as const }
        : submission && { ...submission, tls: "starttls" as const };
      if (!imaps || !smtp) return null;
      return {
        name: "",
        login: address,
        servers: { imap: { ...imaps, tls: "tls" as const }, smtp },
      };
    },
  ]);
  if (!answer) return null;
  // A company at a known service often only shows in the names of the servers.
  const same = presetBehind(answer.servers.imap.host);
  if (same?.instead === "outlook") return from(same, address);
  return {
    name: answer.name || same?.name || domain,
    servers: answer.servers,
    login: answer.login,
    help: same?.help ?? null,
    instead: null,
    savesSent: same?.savesSent ?? false,
  };
}
