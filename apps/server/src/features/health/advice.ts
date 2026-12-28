import { htmlToText } from "../../mail/html";

export type Advice = {
  about: "links" | "shouting" | "mismatch" | "pictures" | "words" | "subject";
  text: string;
};

const host = (url: string) => {
  const found = url.trim().match(/^(?:https?:\/\/)?(?:www\.)?([\w-]+(?:\.[\w-]+)+)/i)?.[1];
  return found?.toLowerCase() ?? null;
};
const base = (name: string) => name.split(".").slice(-2).join(".");

/** Phrases that filters have seen in more spam than in real mail. One alone means little. */
const suspicious =
  /\b(act now|limited time|100% free|risk[- ]free|click (here|below)|buy now|earn money|no obligation|guaranteed|winner|congratulations you|double your|once in a lifetime|this is not spam|dear (friend|sir or madam))\b/gi;

/** Things in a draft that make mail services suspicious. Advice only: it never stops anything. */
export function lookAtDraft(
  { subject, html }: { subject: string; html: string },
  maxLinks = 5,
): Advice[] {
  const advice: Advice[] = [];
  // The signature is the same in every email, so there is no point in repeating what is in it.
  const own = html.split(/<div data-signature/i)[0] ?? html;
  const text = htmlToText(own);
  const links = [...own.matchAll(/<a\b[^>]*?\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].filter(
    ([, url = ""]) => /^https?:/i.test(url),
  );
  if (links.length > maxLinks)
    advice.push({
      about: "links",
      text: `There are ${links.length} links. Mail with many links often ends up in spam.`,
    });
  const wrong = links.find(([, url = "", label = ""]) => {
    const shown = host(label.replace(/<[^>]+>/g, ""));
    const real = host(url);
    return shown && real && base(shown) !== base(real);
  });
  if (wrong) {
    const [, url = "", label = ""] = wrong;
    advice.push({
      about: "mismatch",
      text: `A link says ${host(label.replace(/<[^>]+>/g, ""))} but leads to ${host(url)}. That looks like fraud.`,
    });
  }
  const letters = subject.replace(/[^\p{L}]/gu, "");
  if (letters.length > 5 && letters === letters.toUpperCase() && letters !== letters.toLowerCase())
    advice.push({ about: "subject", text: "The subject is all capital letters." });
  else if (/[!?]{2,}|!.*!/.test(subject))
    advice.push({
      about: "subject",
      text: "The subject has more than one exclamation or question mark.",
    });
  const loud = text.match(/\b\p{Lu}{4,}\b/gu) ?? [];
  if (loud.length > 4 || (text.match(/!/g)?.length ?? 0) > 4)
    advice.push({
      about: "shouting",
      text: "Many capitals or exclamation marks read as shouting.",
    });
  if (/<img\b/i.test(own) && text.replace(/\s/g, "").length < 100)
    advice.push({
      about: "pictures",
      text: "It is mostly a picture. Without words, filters can't tell what it is, and many people won't see it.",
    });
  const words = [
    ...new Set([...`${subject}\n${text}`.matchAll(suspicious)].map(([w]) => w.toLowerCase())),
  ];
  if (words.length > 1)
    advice.push({
      about: "words",
      text: `Filters often see these words in spam: ${words.slice(0, 4).join(", ")}.`,
    });
  return advice;
}
