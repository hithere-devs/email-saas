import { describe, expect, it } from "vitest";
import { findService, type Lookups, readAutoconfig } from "./find";
import { pin } from "./hosts";

const nothing = async () => {
  throw new Error("Nothing there");
};
const look = (more: Partial<Lookups> = {}): Lookups => ({
  text: nothing,
  srv: nothing,
  mx: nothing,
  ...more,
});

const autoconfig = `<?xml version="1.0"?><clientConfig version="1.1"><emailProvider id="acme.example">
  <domain>acme.example</domain><displayName>Acme Mail</displayName><displayShortName>Acme</displayShortName>
  <incomingServer type="pop3"><hostname>pop.acme.example</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
  <incomingServer type="imap"><hostname>plain.acme.example</hostname><port>143</port><socketType>plain</socketType><username>%EMAILADDRESS%</username></incomingServer>
  <incomingServer type="imap"><hostname>IMAP.%EMAILDOMAIN%</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILLOCALPART%</username></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.acme.example</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILLOCALPART%</username></outgoingServer>
</emailProvider></clientConfig>`;

describe("finding the settings of a mail service", () => {
  it("knows the usual ones, and what they want first", async () => {
    expect(await findService("sam@icloud.com", look())).toMatchObject({
      name: "iCloud",
      servers: {
        imap: { host: "imap.mail.me.com", port: 993, tls: "tls" },
        smtp: { tls: "starttls" },
      },
      help: { text: expect.stringContaining("password made just for this app") },
    });
    expect((await findService("sam@yahoo.co.uk", look()))?.name).toBe("Yahoo");
    expect(await findService("sam@hotmail.fr", look())).toMatchObject({ instead: "outlook" });
    expect(await findService("sam@proton.me", look())).toMatchObject({
      instead: "none",
      servers: null,
    });
  });

  it("recognizes a company address at a known service by where its mail goes", async () => {
    const mx = (exchange: string) => look({ mx: async () => [{ exchange, priority: 1 }] });
    expect(await findService("sam@acme.example", mx("in1-smtp.messagingengine.com"))).toMatchObject(
      {
        name: "Fastmail",
        login: "sam@acme.example",
      },
    );
    expect(
      await findService("sam@acme.example", mx("acme-example.mail.protection.outlook.com")),
    ).toMatchObject({ instead: "outlook" });
    expect(await findService("sam@acme.example", mx("aspmx.l.google.com"))).toMatchObject({
      instead: "gmail",
    });
  });

  it("reads what the domain publishes, and never offers a plain connection", async () => {
    const asked: string[] = [];
    const text = async (url: string) => {
      asked.push(url);
      if (!url.includes(".well-known")) throw new Error("Nothing there");
      return autoconfig;
    };
    expect(await findService("sam@acme.example", look({ text }))).toMatchObject({
      name: "Acme",
      login: "sam",
      servers: {
        imap: { host: "imap.acme.example", port: 993, tls: "tls" },
        smtp: { host: "smtp.acme.example", port: 587, tls: "starttls" },
      },
    });
    // The person's name is nobody's business.
    expect(asked.join()).not.toContain("sam");
    expect(
      readAutoconfig(autoconfig.replace(/SSL|STARTTLS/g, "plain"), "sam@acme.example"),
    ).toBeNull();
  });

  it("falls back to the records in DNS, and says when there is nothing", async () => {
    const srv = async (name: string) =>
      name.startsWith("_imaps.")
        ? [{ name: "mail.acme.example", port: 993, priority: 1 }]
        : name.startsWith("_submission.")
          ? [{ name: "mail.acme.example", port: 587, priority: 1 }]
          : [];
    expect(await findService("sam@acme.example", look({ srv }))).toMatchObject({
      name: "acme.example",
      servers: { imap: { port: 993, tls: "tls" }, smtp: { port: 587, tls: "starttls" } },
    });
    expect(await findService("sam@acme.example", look())).toBeNull();
  });
});

describe("the address of a mail server", () => {
  it("is refused when it leads inside", async () => {
    for (const host of ["localhost", "127.0.0.1", "10.0.0.5", "[::1]", "mail", "169.254.169.254"])
      await expect(pin(host, 993), host).rejects.toThrow();
    // A public name for a private address.
    await expect(pin("localtest.me", 993)).rejects.toThrow();
    await expect(pin("example.com", 22)).rejects.toThrow(/not used for mail/);
  });
});
