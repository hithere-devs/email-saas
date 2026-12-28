import { type GuardedFetchError, guardedFetch } from "guarded-fetch";
import { env } from "../env";
import { htmlToText, tidyText } from "../mail/html";

/*
 * Reading the web. Addresses come from people, models and pages, so every request goes through a
 * guard that refuses private networks, also after a redirect or a changed DNS answer.
 */

export type Page = { url: string; title: string; text: string; links: string[] };
export type Found = { title: string; url: string; about: string };
export type Web = {
  read: (url: string, signal?: AbortSignal) => Promise<Page>;
  search: ((query: string, signal?: AbortSignal) => Promise<Found[]>) | null;
};

const PAGE_BYTES = 4 * 1024 * 1024;
const agentName = "Mozilla/5.0 (compatible; HithereMail/2.0)";

const plain = (html: string) => htmlToText(html).replace(/\s+/g, " ").trim();

/** Keeps what a person would read, and the links worth following. */
export function readHtml(html: string, url: string): Page {
  const title = plain(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const body = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg|iframe|form)\b[\s\S]*?<\/\1>/gi, " ");
  const main = body.replace(/<(nav|footer|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const links = new Map<string, string>();
  for (const [, attributes = "", label = ""] of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attributes.match(/href\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.replaceAll("&amp;", "&");
    const name = plain(label).slice(0, 80);
    if (!href || !name || !URL.canParse(href, url)) continue;
    const target = new URL(href, url);
    target.hash = "";
    // Addresses for mail are often only in the link.
    if (target.protocol === "mailto:") links.set(target.href, name);
    else if (/^https?:$/.test(target.protocol) && target.href !== url) links.set(target.href, name);
  }
  // A page that is all navigation still says something.
  const text = htmlToText(main);
  return {
    url,
    title,
    text: text.length > 200 ? text : htmlToText(body),
    links: [...links].slice(0, 60).map(([href, name]) => `${name}: ${href}`),
  };
}

export class PageProblem extends Error {}

/** Reads up to a limit, so a page that never ends costs nothing. */
export async function firstPart(response: Response, limit: number) {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    parts.push(part);
    size += part.length;
    if (size >= limit) break;
  }
  return Buffer.concat(parts).subarray(0, limit).toString("utf8");
}

async function read(url: string, signal?: AbortSignal): Promise<Page> {
  const address = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  if (!URL.canParse(address)) throw new PageProblem("That is not a web address.");
  let response: Response;
  let text: string;
  try {
    response = await guardedFetch(address, {
      timeoutMs: 20_000,
      signal,
      headers: { "User-Agent": agentName, Accept: "text/html,text/plain,application/json" },
    });
    text = await firstPart(response, PAGE_BYTES);
  } catch (error) {
    if (signal?.aborted) throw error;
    const code = (error as GuardedFetchError).code;
    throw new PageProblem(
      code === "hostname_unsafe" || code === "protocol_not_allowed"
        ? "That address is not on the public web, so it was not opened."
        : "The page could not be opened.",
    );
  }
  if (!response.ok) throw new PageProblem(`The page answered with an error (${response.status}).`);
  const type = response.headers.get("content-type") ?? "";
  if (/html|xml/i.test(type)) return readHtml(text, response.url || address);
  if (/^text\/|json/i.test(type))
    return { url: response.url || address, title: "", text: tidyText(text), links: [] };
  throw new PageProblem("That is a file, not a page with text.");
}

type Raw = { title?: string; url?: string; content?: string; description?: string };

/** Services that search the web. The first one that is set up is used. */
function searcher(): Web["search"] {
  const { SEARCH_URL, BRAVE_API_KEY, TAVILY_API_KEY } = env();
  const ask = async (url: string | URL, init: RequestInit, signal?: AbortSignal) => {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) throw new PageProblem(`Web search answered with ${response.status}.`);
    return (await response.json()) as { results?: Raw[]; web?: { results?: Raw[] } };
  };
  const tidy = (list: Raw[] = []): Found[] =>
    list.slice(0, 8).flatMap((r) =>
      r.url
        ? {
            title: plain(r.title ?? ""),
            url: r.url,
            about: plain(r.content ?? r.description ?? "").slice(0, 300),
          }
        : [],
    );
  if (SEARCH_URL)
    return async (query, signal) => {
      const url = new URL("search", SEARCH_URL.replace(/\/?$/, "/"));
      url.search = new URLSearchParams({ q: query, format: "json" }).toString();
      return tidy((await ask(url, {}, signal)).results);
    };
  if (BRAVE_API_KEY)
    return async (query, signal) => {
      const url = `https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: "8" })}`;
      const headers = { "X-Subscription-Token": BRAVE_API_KEY, Accept: "application/json" };
      return tidy((await ask(url, { headers }, signal)).web?.results);
    };
  if (TAVILY_API_KEY)
    return async (query, signal) =>
      tidy(
        (
          await ask(
            "https://api.tavily.com/search",
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${TAVILY_API_KEY}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ query, max_results: 8 }),
            },
            signal,
          )
        ).results,
      );
  return null;
}

export const openWeb = (): Web => ({ read, search: searcher() });
export const canSearchWeb = () => searcher() !== null;
