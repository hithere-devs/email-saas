import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { chatModel } from "../../ai/model";
import { forPerson } from "../../ai/priority";
import { bad, missing, router, userProcedure } from "../../api/trpc";
import { getFeature } from "../settings";
import { writeAbout } from "./ai";
import { inDays } from "./jobs";
import {
  addNote,
  changeNote,
  cleanAddress,
  getPerson,
  isOwnAddress,
  joinPeople,
  keepApart,
  likelySame,
  listPeople,
  peopleFacets,
  personFiles,
  personThreads,
  splitPerson,
  updatePerson,
} from "./people";

const whileOn = userProcedure.use(async ({ ctx, next }) => {
  const { on, settings } = await getFeature(ctx.db, ctx.user.id, "people");
  if (!on) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "People is turned off." });
  return next({ ctx: { ...ctx, settings } });
});
const address = z.string().trim().min(3).max(320).transform(cleanAddress);
const who = z.object({ address });
const short = (max: number) => z.string().trim().max(max);

export const peopleRoutes = router({
  list: whileOn
    .input(
      z.object({
        mailboxId: z.string().optional(),
        search: z.string().max(200).optional(),
        sort: z.enum(["recent", "most", "name", "waiting"]).optional(),
        tag: z.string().optional(),
        organisation: z.string().optional(),
        due: z.boolean().optional(),
        cursor: z.number().int().min(0).nullish(),
      }),
    )
    .query(({ ctx, input: { cursor, ...input } }) =>
      listPeople(ctx.db, ctx.user.id, {
        ...input,
        sort: input.sort ?? ctx.settings.sort,
        who: ctx.settings.who,
        due: input.due && ctx.settings.keep,
        offset: cursor ?? 0,
      }),
    ),

  /** Tags and organisations to choose from, and how many wait to be written to. */
  facets: whileOn
    .input(z.object({ mailboxId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const found = await peopleFacets(ctx.db, ctx.user.id, { ...input, who: ctx.settings.who });
      return ctx.settings.keep ? found : { ...found, due: 0 };
    }),

  get: whileOn.input(who).query(async ({ ctx, input }) => {
    if (await isOwnAddress(ctx.db, ctx.user.id, input.address))
      throw bad("That address is your own.");
    const found = await getPerson(ctx.db, ctx.user.id, input.address, ctx.settings);
    if (!found) throw missing("person");
    return found;
  }),
  threads: whileOn
    .input(who.extend({ cursor: z.object({ at: z.date(), id: z.string() }).nullish() }))
    .query(({ ctx, input }) => personThreads(ctx.db, ctx.user.id, input.address, input.cursor)),
  files: whileOn
    .input(who)
    .query(({ ctx, input }) => personFiles(ctx.db, ctx.user.id, input.address)),

  update: whileOn
    .input(
      who.extend({
        name: short(200).nullable().optional(),
        organisation: short(100).nullable().optional(),
        tags: z.array(short(30)).max(20).optional(),
        fields: z
          .array(z.object({ name: short(40).min(1), value: short(500) }))
          .max(30)
          .optional(),
        keepWeeks: z.number().int().min(1).max(104).nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input: { address, ...patch } }) => {
      if (!Object.keys(patch).length) return { address };
      // An emptied name goes back to the one from their mail.
      await updatePerson(ctx.db, ctx.user.id, address, {
        ...patch,
        ...(patch.name !== undefined && { name: patch.name || null }),
        ...(patch.organisation !== undefined && { organisation: patch.organisation || null }),
      });
      return { address };
    }),
  /** Not now: the reminder comes back after some days. */
  later: whileOn
    .input(who.extend({ days: z.number().int().min(1).max(365) }))
    .mutation(async ({ ctx, input }) => {
      await updatePerson(ctx.db, ctx.user.id, input.address, { quietUntil: inDays(input.days) });
      return { address: input.address };
    }),

  addNote: whileOn
    .input(who.extend({ text: short(5000).min(1) }))
    .mutation(async ({ ctx, input }) => {
      const made = await addNote(ctx.db, ctx.user.id, input.address, input.text);
      return { id: made?.id };
    }),
  /** Without a text the note is removed. */
  changeNote: whileOn
    .input(z.object({ id: z.string(), text: short(5000).nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await changeNote(ctx.db, ctx.user.id, input.id, input.text || null)))
        throw missing("note");
      return { id: input.id };
    }),

  /** Addresses that may be the same person: about one of them, or everywhere. */
  same: whileOn
    .input(who.partial())
    .query(async ({ ctx, input }) =>
      ctx.settings.joining === "never"
        ? []
        : (await likelySame(ctx.db, ctx.user.id, input.address)).slice(0, 20),
    ),
  join: whileOn.input(who.extend({ other: address })).mutation(async ({ ctx, input }) => {
    if (await isOwnAddress(ctx.db, ctx.user.id, input.other))
      throw bad("That address is your own.");
    if (!z.email().safeParse(input.other).success) throw bad("Give the full email address.");
    await joinPeople(ctx.db, ctx.user.id, input.address, input.other);
    return { address: input.address };
  }),
  apart: whileOn.input(who.extend({ other: address })).mutation(async ({ ctx, input }) => {
    await keepApart(ctx.db, ctx.user.id, input.address, [input.other]);
    return { address: input.address };
  }),
  split: whileOn.input(who).mutation(async ({ ctx, input }) => {
    if (!(await splitPerson(ctx.db, ctx.user.id, input.address))) throw missing("address");
    return { address: input.address };
  }),

  writeAbout: whileOn.input(who).mutation(async ({ ctx, input }) => {
    if (ctx.settings.about === "never") throw bad("AI summaries of people are turned off.");
    const model = chatModel();
    if (!model) throw bad("No AI model is connected.");
    const about = await forPerson(() =>
      writeAbout(ctx.db, model, ctx.user.id, input.address),
    ).catch((error) => {
      console.error("AI request failed:", error);
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: "The AI model did not answer. Try again in a moment.",
      });
    });
    if (!about) throw bad("There is not enough mail with them to say anything.");
    return about;
  }),
  /** Removes the summary, for when it is wrong. */
  forgetAbout: whileOn.input(who).mutation(async ({ ctx, input }) => {
    await updatePerson(ctx.db, ctx.user.id, input.address, { about: null, aboutAt: null });
    return { address: input.address };
  }),
});
