import { describe, expect, it } from "vitest";
import { withoutQuotes } from "../mail/html";
import type { GmailPart } from "./client";
import { composeRaw } from "./compose";
import { parseMessage } from "./parse";

const b64 = (text: string | Uint8Array) => Buffer.from(text as string).toString("base64url");
const parse = (payload: GmailPart) =>
  parseMessage({ id: "1", threadId: "t", internalDate: "1767000000000", labelIds: [], payload });
const h = (headers: Record<string, string>) =>
  Object.entries(headers).map(([name, value]) => ({ name, value }));

describe("reading Gmail messages", () => {
  it("finds the text, files and pictures in a nested message", () => {
    const mail = parse({
      mimeType: "multipart/mixed",
      headers: h({ Subject: "Plan", From: '"Chen, Maya" <maya@x.example>' }),
      parts: [
        {
          mimeType: "multipart/related",
          parts: [
            {
              mimeType: "multipart/alternative",
              parts: [
                { mimeType: "text/plain", body: { data: b64("Plain") } },
                {
                  mimeType: "text/html",
                  body: { data: b64('<p>Rich</p><img src="cid:logo@x">') },
                },
              ],
            },
            {
              partId: "0.1",
              mimeType: "image/png",
              filename: "logo.png",
              headers: h({ "Content-ID": "<logo@x>", "Content-Disposition": "inline" }),
              body: { attachmentId: "a", size: 10 },
            },
          ],
        },
        {
          partId: "1",
          mimeType: "application/pdf",
          filename: "plan.pdf",
          headers: h({ "Content-Disposition": "attachment" }),
          body: { attachmentId: "b", size: 999 },
        },
        {
          partId: "2",
          mimeType: "message/rfc822",
          filename: "forwarded.eml",
          body: { attachmentId: "c", size: 5 },
          parts: [{ mimeType: "text/plain", body: { data: b64("Not this text") } }],
        },
      ],
    });
    expect(mail).toMatchObject({
      from: { name: "Chen, Maya", address: "maya@x.example" },
      text: "Rich",
      files: [
        { name: "logo.png", contentId: "logo@x", partId: "0.1" },
        { name: "plan.pdf", contentId: null, size: 999 },
        { name: "forwarded.eml", contentId: null },
      ],
    });
  });

  it("reads other alphabets and old encodings", () => {
    const mail = parse({
      mimeType: "text/plain",
      headers: h({
        Subject: "=?UTF-8?B?4KSo4KSu4KS44KWN4KSk4KWH?=",
        From: "=?ISO-8859-1?Q?Andr=E9?= <andre@x.example>",
        "Content-Type": 'text/plain; charset="iso-8859-1"',
      }),
      body: { data: b64(Uint8Array.from([0x63, 0x61, 0x66, 0xe9])) },
    });
    expect(mail).toMatchObject({ subject: "नमस्ते", from: { name: "André" }, text: "café" });
  });

  it("survives messages with almost nothing in them", () => {
    expect(parseMessage({ id: "1", threadId: "t" })).toMatchObject({
      subject: "No subject",
      from: { name: "Unknown sender", address: "" },
      to: [],
      text: "",
    });
    expect(parse({ mimeType: "text/plain", body: { data: b64("a\u0000b") } }).text).toBe("ab");
  });

  it("only offers a web page for unsubscribing", () => {
    const url = (value: string) =>
      parse({ headers: h({ "List-Unsubscribe": value }) }).unsubscribeUrl;
    expect(url("<mailto:off@x.example>, <https://x.example/off>")).toBe("https://x.example/off");
    expect(url("<mailto:off@x.example>")).toBeNull();
    expect(url("<javascript:alert(1)>")).toBeNull();
  });
});

describe("automated mail", () => {
  const automated = (headers: Record<string, string>, extra: GmailPart = {}) =>
    parse({ mimeType: "text/plain", ...extra, headers: h(headers) }).automated;

  it("is recognised by its headers", () => {
    expect(automated({ "Auto-Submitted": "auto-generated" })).toBe(true);
    expect(automated({ "Auto-Submitted": "auto-replied; owner=x" })).toBe(true);
    expect(automated({ Precedence: "Bulk" })).toBe(true);
    expect(automated({ "List-Id": "<news.x.example>" })).toBe(true);
    expect(automated({ "Feedback-ID": "1:login:x" })).toBe(true);
    expect(automated({ "X-Auto-Response-Suppress": "All" })).toBe(true);
    expect(automated({ "Auto-Submitted": "no", Precedence: "normal" })).toBe(false);
    expect(automated({ From: "Maya <maya@x.example>" })).toBe(false);
  });

  it("includes what a calendar writes, but not a file a person attached", () => {
    const calendar = (part: GmailPart) =>
      automated(
        {},
        {
          mimeType: "multipart/mixed",
          parts: [{ mimeType: "text/plain", body: { data: b64("Hi") } }, part],
        },
      );
    const type = (method: string) =>
      h({ "Content-Type": `text/calendar; charset="UTF-8"; method=${method}` });
    expect(calendar({ mimeType: "text/calendar", headers: type("REQUEST") })).toBe(true);
    expect(
      calendar({ mimeType: "text/calendar", filename: "invite.ics", headers: type("CANCEL") }),
    ).toBe(true);
    expect(
      calendar({
        mimeType: "text/calendar",
        body: { data: b64("BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\n") },
      }),
    ).toBe(true);
    expect(calendar({ mimeType: "text/calendar", filename: "trip.ics" })).toBe(false);
    expect(calendar({ mimeType: "text/calendar", headers: type("PUBLISH") })).toBe(false);
    // Someone forwarding an invitation is a person.
    expect(
      calendar({
        mimeType: "message/rfc822",
        filename: "forwarded.eml",
        parts: [{ mimeType: "text/calendar", headers: type("REQUEST") }],
      }),
    ).toBe(false);
  });
});

describe("quoted history", () => {
  it("is dropped below a reply", () => {
    expect(
      withoutQuotes(
        "Yes, go ahead.\n\nOn Mon, 4 Jan 2027 at 10:00, Maya <m@x.example> wrote:\n> Ok?",
      ),
    ).toBe("Yes, go ahead.");
    expect(
      withoutQuotes("Fine.\n\nOn Mon, 4 Jan 2027 at 10:00, Maya Chen\n<m@x.example> wrote:\n\nOk?"),
    ).toBe("Fine.");
    expect(withoutQuotes("Fine.\n\nFrom: Maya\nSent: Monday\nTo: Sam\nSubject: Hi\n\nOk?")).toBe(
      "Fine.",
    );
  });
  it("is kept when there is nothing else, and ordinary text is left alone", () => {
    const forward = "---------- Forwarded message ---------\nFrom: Maya\n\nSee this.";
    expect(withoutQuotes(forward)).toBe(forward);
    const plain = "On Monday I wrote: the plan is fine.\nSee you.";
    expect(withoutQuotes(plain)).toBe(plain);
  });
});

describe("writing mail", () => {
  const write = async (extra = {}) =>
    Buffer.from(
      await composeRaw({
        from: { name: "Sam", address: "sam@x.example" },
        to: [{ name: "Maya", address: "maya@x.example" }],
        cc: [],
        bcc: [{ name: "", address: "hidden@x.example" }],
        subject: "Café",
        html: "<p>Hi</p>",
        text: "Hi",
        ...extra,
      }),
      "base64url",
    ).toString();

  it("keeps Bcc for Gmail, and links replies to the conversation", async () => {
    const raw = await write({ inReplyTo: "<b@x>", references: "<a@x>" });
    expect(raw).toMatch(/^Bcc: hidden@x\.example/m);
    expect(raw).toMatch(/^In-Reply-To: <b@x>/m);
    expect(raw).toMatch(/^References: <a@x> <b@x>/m);
    expect(raw).toMatch(/^Subject: =\?UTF-8\?/m);
  });

  it("does not let a subject or name add headers", async () => {
    const raw = await write({
      subject: "Hi\r\nBcc: evil@x.example",
      to: [{ name: "Maya\r\nBcc: evil@x.example", address: "maya@x.example" }],
    });
    expect(raw).not.toMatch(/^Bcc: evil/m);
  });
});
