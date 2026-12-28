import { z } from "zod";

/** The parts of a person's page. Their mail stands on the left, and what you noted on the right. */
export const personParts = [
  "about",
  "numbers",
  "conversations",
  "files",
  "keep",
  "notes",
  "tags",
  "fields",
] as const;
export type PersonPart = (typeof personParts)[number];

export const peopleSettings = z.object({
  /* Who is in the list. */
  /** written: people you wrote to. people: also those who wrote to you. everyone: also programs. */
  who: z.enum(["written", "people", "everyone"]).default("people"),
  sort: z.enum(["recent", "most", "name", "waiting"]).default("recent"),

  /* Their page. The parts that are shown, in this order. */
  parts: z.array(z.enum(personParts)).default([...personParts]),
  /** Whether they opened your mail and clicked links in it. */
  showOpens: z.boolean().default(true),
  /** The names of senders lead to their page. */
  links: z.boolean().default(true),
  /** A small card beside an open conversation. */
  card: z.boolean().default(true),
  cardNotes: z.boolean().default(true),

  /* AI. */
  about: z.enum(["never", "asked", "auto"]).default("asked"),
  /** For auto: from how many emails on, and after how many days it is written again. */
  aboutFrom: z.number().int().min(2).max(100).default(6),
  aboutDays: z.number().int().min(1).max(365).default(30),
  aboutPerDay: z.number().int().min(1).max(200).default(20),
  /** The AI sees your notes when it writes to that person. */
  notesForAi: z.boolean().default(false),

  /* Keeping in touch. */
  keep: z.boolean().default(true),
  keepWeeks: z.number().int().min(1).max(52).default(6),
  /** Also tells the phone, once each time someone's turn has come. */
  keepTell: z.boolean().default(true),

  /* The same person with several addresses. */
  joining: z.enum(["suggest", "auto", "never"]).default("suggest"),
});
