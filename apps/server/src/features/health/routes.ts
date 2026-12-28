import { z } from "zod";
import { bad, missing, router, userProcedure } from "../../api/trpc";
import { findMailbox } from "../../mail/access";
import { addressOrDomain } from "../followups/settings";
import { getFeature } from "../settings";
import { lookAtDraft } from "./advice";
import { checkMailbox } from "./check";
import { addNever, allowAgain, asEntry, listNever, onNeverList } from "./never";
import { canOptOut } from "./opt-out";
import { overview } from "./overview";
import { goOn } from "./watch";

const byMailbox = z.object({ mailboxId: z.string() });

export const healthRoutes = router({
  overview: userProcedure
    .input(z.object({ mailboxId: z.string().optional() }).optional())
    .query(({ ctx, input }) => overview(ctx.db, ctx.user.id, input?.mailboxId)),
  /** Whether a way to opt out would work from here. */
  reachable: userProcedure.query(() => canOptOut()),

  recheck: userProcedure.input(byMailbox).mutation(async ({ ctx, input }) => {
    const box = await findMailbox(ctx.db, ctx.user.id, input.mailboxId);
    if (!box) throw missing("mailbox");
    if (box.provider === "sample")
      throw bad("Sample mail has a made-up address, so there is nothing to look up.");
    const { settings } = await getFeature(ctx.db, ctx.user.id, "health");
    await checkMailbox(ctx.db, box, settings);
    return input;
  }),
  goOn: userProcedure.input(byMailbox).mutation(async ({ ctx, input }) => {
    const box = await findMailbox(ctx.db, ctx.user.id, input.mailboxId);
    if (!box) throw missing("mailbox");
    const { settings } = await getFeature(ctx.db, ctx.user.id, "health");
    await goOn(ctx.db, box, settings);
    return input;
  }),

  never: userProcedure.query(({ ctx }) => listNever(ctx.db, ctx.user.id)),
  addNever: userProcedure
    .input(z.object({ text: z.string().max(20_000), note: z.string().trim().max(300).optional() }))
    .mutation(async ({ ctx, input }) => {
      const words = input.text.split(/[\s,;<>]+/).filter((w) => w.includes("."));
      const read = words.map((word) => addressOrDomain.safeParse(word));
      const wrong = read.findIndex((r) => !r.success);
      if (!words.length || wrong >= 0)
        throw bad(`${words[wrong] ?? "That"} is not an address or a domain like example.com.`);
      const entries = read.flatMap((r) => (r.success ? [asEntry(r.data)] : []));
      const added = await addNever(
        ctx.db,
        ctx.user.id,
        entries.map((address) => ({ address, why: "person" as const, note: input.note })),
      );
      return { added };
    }),
  allowAgain: userProcedure
    .input(z.object({ address: z.string().max(320) }))
    .mutation(async ({ ctx, input }) => {
      if (!(await allowAgain(ctx.db, ctx.user.id, input.address))) throw missing("entry");
      return input;
    }),

  /** Advice while someone writes. Empty while the feature or this part of it is off. */
  look: userProcedure
    .input(
      z.object({
        to: z.array(z.string().max(320)).max(300),
        subject: z.string().max(1000),
        html: z.string().max(500_000),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { on, settings } = await getFeature(ctx.db, ctx.user.id, "health");
      if (!on) return { advice: [], never: [] };
      return {
        advice: settings.checkDrafts ? lookAtDraft(input, settings.maxLinks) : [],
        never: settings.warnByHand ? await onNeverList(ctx.db, ctx.user.id, input.to) : [],
      };
    }),
});
