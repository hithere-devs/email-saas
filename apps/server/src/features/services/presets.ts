import type { Server, Servers } from "../../db/schema";

export type Preset = {
  name: string;
  domains: RegExp;
  servers?: Servers;
  /** Where to make a password for one app, or what else has to be done there first. */
  help?: { text: string; url?: string };
  /** What is needed instead, when IMAP with a password does not work there. */
  instead?: "gmail" | "outlook" | "none";
  savesSent?: boolean;
  /** Some want only the part before the @. */
  login?: "name";
};

const tls = (host: string, port: number): Server => ({ host, port, tls: "tls" });
const start = (host: string, port = 587): Server => ({ host, port, tls: "starttls" });

/** Services whose settings are known. Everything else is looked up, or filled in by hand. */
export const presets: Preset[] = [
  {
    name: "iCloud",
    domains: /^(icloud|me|mac)\.com$/,
    servers: { imap: tls("imap.mail.me.com", 993), smtp: start("smtp.mail.me.com") },
    help: {
      text: "Apple wants a password made just for this app. Under Sign-In and Security, choose App-Specific Passwords.",
      url: "https://account.apple.com/account/manage",
    },
  },
  {
    name: "Yahoo",
    domains: /^(yahoo\.[a-z.]+|ymail\.com|rocketmail\.com)$/,
    servers: { imap: tls("imap.mail.yahoo.com", 993), smtp: tls("smtp.mail.yahoo.com", 465) },
    help: {
      text: "Yahoo wants a password made just for this app. Under Security, choose Generate app password.",
      url: "https://login.yahoo.com/account/security",
    },
    savesSent: true,
  },
  {
    name: "AOL",
    domains: /^(aol\.[a-z.]+|aim\.com)$/,
    servers: { imap: tls("imap.aol.com", 993), smtp: tls("smtp.aol.com", 465) },
    help: {
      text: "AOL wants a password made just for this app. Under Security, choose Generate app password.",
      url: "https://login.aol.com/account/security",
    },
    savesSent: true,
  },
  {
    name: "Fastmail",
    domains: /^(fastmail\.[a-z.]+|messagingengine\.com|sent\.com|fastmail\.fm)$/,
    servers: { imap: tls("imap.fastmail.com", 993), smtp: tls("smtp.fastmail.com", 465) },
    help: {
      text: "Fastmail wants a password made just for this app. Under Privacy & Security, choose Manage app passwords, and pick Mail.",
      url: "https://app.fastmail.com/settings/security",
    },
  },
  {
    name: "Zoho Mail",
    domains: /^(zoho\.[a-z.]+|zohomail\.[a-z.]+)$/,
    servers: { imap: tls("imap.zoho.com", 993), smtp: tls("smtp.zoho.com", 465) },
    help: {
      text: "Turn on IMAP in Zoho's mail settings first. With two-step sign-in, make a password for this app under Security.",
      url: "https://accounts.zoho.com/home#security/app_password",
    },
    savesSent: true,
  },
  {
    name: "GMX",
    domains: /^gmx\.(com|us|co\.uk|es|fr|it|ca)$/,
    servers: { imap: tls("imap.gmx.com", 993), smtp: start("mail.gmx.com") },
    help: {
      text: "Allow other mail apps first: in GMX, open Settings, then POP3 & IMAP.",
      url: "https://www.gmx.com/",
    },
  },
  {
    name: "GMX",
    domains: /^gmx\.(net|de|at|ch|li)$/,
    servers: { imap: tls("imap.gmx.net", 993), smtp: start("mail.gmx.net") },
    help: {
      text: "Allow other mail apps first: in GMX, open Einstellungen, then POP3/IMAP Abruf.",
      url: "https://www.gmx.net/",
    },
  },
  {
    name: "WEB.DE",
    domains: /^web\.de$/,
    servers: { imap: tls("imap.web.de", 993), smtp: start("smtp.web.de") },
    help: {
      text: "Allow other mail apps first: in WEB.DE, open Einstellungen, then POP3/IMAP Abruf.",
      url: "https://web.de/",
    },
  },
  {
    name: "mail.com",
    domains: /^(mail\.com|email\.com|usa\.com|post\.com)$/,
    servers: { imap: tls("imap.mail.com", 993), smtp: start("smtp.mail.com") },
    help: {
      text: "mail.com only allows other mail apps with a Premium account.",
      url: "https://www.mail.com/",
    },
  },
  {
    name: "Yandex",
    domains: /^(yandex\.[a-z.]+|ya\.ru)$/,
    servers: { imap: tls("imap.yandex.com", 993), smtp: tls("smtp.yandex.com", 465) },
    help: {
      text: "Turn on IMAP in Yandex Mail, then make a password for this app under Security.",
      url: "https://id.yandex.com/security/app-passwords",
    },
  },
  {
    name: "mailbox.org",
    domains: /^mailbox\.org$/,
    servers: { imap: tls("imap.mailbox.org", 993), smtp: tls("smtp.mailbox.org", 465) },
  },
  {
    name: "Posteo",
    domains: /^posteo\.[a-z]+$/,
    servers: { imap: tls("posteo.de", 993), smtp: tls("posteo.de", 465) },
  },
  {
    name: "Rediffmail",
    domains: /^rediffmail\.com$/,
    help: { text: "Rediffmail only allows other mail apps with a paid account." },
  },
  {
    name: "Proton Mail",
    domains: /^(proton\.me|protonmail\.[a-z]+|pm\.me)$/,
    instead: "none",
    help: {
      text: "Proton encrypts mail so that only its own apps can read it. Its Bridge app opens a way in, but only on the computer it runs on, which this server can't reach.",
      url: "https://proton.me/mail/bridge",
    },
  },
  {
    name: "Tuta",
    domains: /^(tuta\.(com|io)|tutanota\.[a-z]+|tutamail\.com|keemail\.me)$/,
    instead: "none",
    help: { text: "Tuta encrypts mail so that only its own apps can read it." },
  },
  { name: "Outlook", domains: /^(outlook|hotmail|live|msn)\.[a-z.]+$/, instead: "outlook" },
  {
    name: "Gmail",
    domains: /^(gmail|googlemail)\.com$/,
    instead: "gmail",
    servers: { imap: tls("imap.gmail.com", 993), smtp: tls("smtp.gmail.com", 465) },
    help: {
      text: "Google wants a password made just for this app. It needs two-step sign-in to be on.",
      url: "https://myaccount.google.com/apppasswords",
    },
    savesSent: true,
  },
];

export const domainOf = (address: string) => address.split("@").at(-1)?.trim().toLowerCase() ?? "";
export const presetFor = (address: string) =>
  presets.find((preset) => preset.domains.test(domainOf(address))) ?? null;

/** Company addresses at a known service, told by where their mail is delivered or their servers. */
const behind: [RegExp, string][] = [
  [/(^|\.)(aspmx\.l\.google|googlemail)\.com$|\.google\.com$/, "Gmail"],
  [/\.(protection|olc\.protection)\.outlook\.com$|\.mx\.microsoft$|office365\.com$/, "Outlook"],
  [/\.messagingengine\.com$|fastmail\.com$/, "Fastmail"],
  [/\.zoho\.(com|eu|in)$|\.zohomail\.com$/, "Zoho Mail"],
  [/\.icloud\.com$|\.mail\.me\.com$/, "iCloud"],
  [/\.protonmail\.ch$/, "Proton Mail"],
  [/\.yandex\.(net|ru|com)$/, "Yandex"],
];
export function presetBehind(host: string) {
  const name = behind.find(([pattern]) => pattern.test(host.toLowerCase()))?.[1];
  return presets.find((preset) => preset.name === name) ?? null;
}
