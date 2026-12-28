import { describe, expect, it } from "vitest";
import { cleanPlain, framedDocument, hasRemoteImages, isDesigned, textToHtml } from "./clean-html";

describe("hostile mail", () => {
  it("loses scripts, handlers, forms and dangerous links", () => {
    const nasty =
      '<p onclick="x()">Hi</p><script>x()</script><a href="javascript:x()">a</a><form action="https://e.example"><input name="p"></form><iframe src="https://e.example"></iframe><img src=x onerror=x()>';
    for (const html of [cleanPlain(nasty), framedDocument(nasty, true)])
      expect(html).not.toMatch(/<script|onclick|onerror|javascript:|<form|<input|<iframe/i);
  });

  it("cannot restyle the app from plain mail", () => {
    const html = cleanPlain('<div style="position:fixed" class="button" id="root">Hi</div>');
    expect(html).toBe("<div>Hi</div>");
  });

  it("opens links in a new tab without telling the site where they came from", () => {
    expect(cleanPlain('<a href="https://a.example">a</a>')).toContain('rel="noopener noreferrer"');
  });

  it("blocks remote images until asked", () => {
    const html = '<img src="https://e.example/open.gif">';
    expect(hasRemoteImages(html)).toBe(true);
    expect(framedDocument(html, false)).toMatch(/img-src data: http[^ "]+\/api\/attachments\/"/);
    expect(framedDocument(html, true)).toContain("img-src https: data:");
    expect(hasRemoteImages('<table background="https://e.example/x.png">')).toBe(true);
    expect(hasRemoteImages('<a href="https://e.example">x</a>')).toBe(false);
  });
});

it("tells designed mail from plain mail", () => {
  expect(isDesigned("<p>Hello</p><table><tr><td>1</td></tr></table>")).toBe(false);
  expect(isDesigned('<td style="background:#fff">1</td>')).toBe(true);
});

it("turns AI text into safe paragraphs", () => {
  expect(textToHtml("Hi <b>\nthere\n\nBye")).toBe("<p>Hi &lt;b&gt;<br>there</p><p>Bye</p>");
});
