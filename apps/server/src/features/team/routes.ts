import { z } from "zod";
import { bad, missing, router, userProcedure } from "../../api/trpc";
import { env } from "../../env";
import { findMailbox } from "../../mail/access";
import { decide, listApprovals } from "./approve";
import { handOutNow } from "./hand";
import { caseStates } from "./history";
import {
  InviteProblem,
  invite,
  listInvites,
  revokeInvite,
  startSharing,
  stopSharing,
  updateShare,
} from "./invite";
import { listTeam, teamNumbers } from "./list";
import { removeMate, teams, updateMate, updateMyself } from "./people";
import type { ShareSettings } from "./share";
import {
  assignMany,
  changeNote,
  clash,
  getConversation,
  present,
  setState,
  TeamProblem,
  writeNote,
  writersOf,
} from "./work";

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const box = z.object({ mailboxId: z.string() });
const inThread = z.object({ threadId: z.string() });
const role = z.enum(["read", "answer", "manage"]);
const words = z.string().trim().min(1).max(5000);
const explain = (error: unknown): never => {
  if (error instanceof InviteProblem || error instanceof TeamProblem) throw bad(error.message);
  throw error;
};

export const teamRoutes = router({
  /** Every shared mailbox this person works in: the people, what was agreed, and who is invited. */
  overview: userProcedure.query(async ({ ctx }) => {
    const [mine, invites] = await Promise.all([
      teams(ctx.db, ctx.user.id),
      listInvites(ctx.db, ctx.user.id),
    ]);
    return {
      me: ctx.user.id,
      mailboxes: mine.map(({ box, right, share, people }) => ({
        id: box.id,
        label: box.label,
        address: box.address,
        color: box.color,
        right,
        ownerName: box.ownerName,
        settings: share,
        people: people.map((p) => ({
          id: p.userId,
          name: p.name,
          // Addresses of accounts are only for those who look after the people.
          email: right === "own" || right === "manage" || p.userId === ctx.user.id ? p.email : null,
          role: p.role,
          takes: p.takes,
          hours: p.hours,
          awayUntil: p.awayUntil,
          ...(p.userId === ctx.user.id && {
            mine: { name: p.ownName, signature: p.signature, inCombined: p.inCombined },
          }),
        })),
      })),
      invites,
    };
  }),

  /** Names for the initials in lists. */
  names: userProcedure.query(async ({ ctx }) => {
    const names = new Map<string, string>();
    for (const { people } of await teams(ctx.db, ctx.user.id))
      for (const { userId, name } of people) if (!names.has(userId)) names.set(userId, name);
    return [...names].map(([id, name]) => ({ id, name, me: id === ctx.user.id }));
  }),

  share: userProcedure.input(box).mutation(async ({ ctx, input }) => {
    if (!(await startSharing(ctx.db, ctx.user.id, input.mailboxId))) throw missing("mailbox");
    return input;
  }),
  unshare: userProcedure.input(box).mutation(async ({ ctx, input }) => {
    if (!(await stopSharing(ctx.db, ctx.user.id, input.mailboxId))) throw missing("mailbox");
    return input;
  }),
  updateShare: userProcedure
    // Checked one by one below. Parsed as a whole, missing choices would become their defaults.
    .input(box.extend({ settings: z.custom<Partial<ShareSettings>>((v) => isObject(v)) }))
    .mutation(async ({ ctx, input: { mailboxId, settings } }) => {
      const found = await findMailbox(ctx.db, ctx.user.id, mailboxId, "manage");
      if (!found?.share) throw missing("shared mailbox");
      if (!(await updateShare(ctx.db, mailboxId, settings).catch(explain)))
        throw missing("shared mailbox");
      return { mailboxId };
    }),

  /** Makes an invitation. The link is in the answer only now, and nothing is sent to anyone. */
  invite: userProcedure
    .input(
      z.object({
        mailboxIds: z.array(z.string()).min(1).max(50),
        role,
        address: z.email().nullish(),
        days: z.number().int().min(1).max(30),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { key, ...made } = await invite(ctx.db, ctx.user.id, input).catch(explain);
      return { ...made, link: `${env().APP_URL.replace(/\/$/, "")}/join#${key}` };
    }),
  revokeInvite: userProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await revokeInvite(ctx.db, ctx.user.id, input.id))) throw missing("invitation");
      return input;
    }),

  updatePerson: userProcedure
    .input(box.extend({ userId: z.string(), role: role.optional(), takes: z.boolean().optional() }))
    .mutation(async ({ ctx, input: { mailboxId, userId, ...patch } }) => {
      if (
        !Object.keys(patch).length ||
        !(await updateMate(ctx.db, ctx.user.id, mailboxId, userId, patch))
      )
        throw missing("person");
      return { mailboxId, userId };
    }),
  /** Takes someone out, or leaves when it is about yourself. */
  removePerson: userProcedure
    .input(box.extend({ userId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await removeMate(ctx.db, ctx.user.id, input.mailboxId, input.userId)))
        throw missing("person");
      return input;
    }),
  /** What each person sets for themselves in one mailbox. */
  updateMe: userProcedure
    .input(
      box.extend({
        name: z.string().trim().max(60).optional(),
        signature: z.string().max(1000).optional(),
        takes: z.boolean().optional(),
        inCombined: z.boolean().optional(),
        awayUntil: z.date().nullish(),
        hours: z
          .object({
            days: z.array(z.number().int().min(0).max(6)).max(7),
            from: z.number().int().min(0).max(23),
            to: z.number().int().min(1).max(24),
          })
          .refine((h) => h.from < h.to, "The day ends before it starts.")
          .nullish(),
      }),
    )
    .mutation(async ({ ctx, input: { mailboxId, ...patch } }) => {
      if (
        !Object.keys(patch).length ||
        !(await updateMyself(ctx.db, ctx.user.id, mailboxId, patch))
      )
        throw missing("shared mailbox");
      return { mailboxId };
    }),

  list: userProcedure
    .input(
      z.object({
        tab: z.enum(["mine", "nobody", "all", "late", "mentions"]),
        state: z.enum(caseStates).default("open"),
        person: z.string().optional(),
        mailboxId: z.string().optional(),
        cursor: z.object({ at: z.date(), id: z.string() }).nullish(),
      }),
    )
    .query(({ ctx, input }) => listTeam(ctx.db, ctx.user.id, input)),
  numbers: userProcedure
    .input(z.object({ mailboxId: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const [numbers, approvals] = await Promise.all([
        teamNumbers(ctx.db, ctx.user.id, input),
        listApprovals(ctx.db, ctx.user.id),
      ]);
      return { ...numbers, tabs: { ...numbers.tabs, approvals: approvals.length } };
    }),

  /** Null for a conversation that is not in a shared mailbox. */
  conversation: userProcedure
    .input(inThread)
    .query(({ ctx, input }) => getConversation(ctx.db, ctx.user.id, input.threadId)),
  writers: userProcedure
    .input(inThread)
    .query(({ ctx, input }) => writersOf(ctx.db, ctx.user.id, input.threadId)),
  assign: userProcedure
    .input(z.object({ threadIds: z.array(z.string()).min(1).max(200), to: z.string().nullable() }))
    .mutation(async ({ ctx, input }) => ({
      changed: await assignMany(ctx.db, ctx.user.id, input.threadIds, input.to).catch(explain),
    })),
  setState: userProcedure
    .input(inThread.extend({ state: z.enum(caseStates) }))
    .mutation(async ({ ctx, input }) => {
      if (!(await setState(ctx.db, ctx.user.id, input.threadId, input.state)))
        throw missing("conversation");
      return input;
    }),
  note: userProcedure.input(inThread.extend({ text: words })).mutation(async ({ ctx, input }) => {
    const saved = await writeNote(ctx.db, ctx.user.id, input.threadId, input.text);
    if (!saved) throw missing("conversation");
    return saved;
  }),
  /** Changes your own note. Without text it is removed. */
  changeNote: userProcedure
    .input(z.object({ id: z.string(), text: words.nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await changeNote(ctx.db, ctx.user.id, input.id, input.text))) throw missing("note");
      return { id: input.id };
    }),
  present: userProcedure
    .input(inThread.extend({ doing: z.enum(["reading", "answering"]).nullable() }))
    .mutation(async ({ ctx, input }) => ({
      ok: await present(ctx.db, ctx.user.id, input.threadId, input.doing),
    })),
  /** Asked right before an answer goes out. Null when nobody else is busy with it. */
  clash: userProcedure
    .input(inThread)
    .query(({ ctx, input }) => clash(ctx.db, ctx.user.id, input.threadId)),

  approvals: userProcedure.query(({ ctx }) => listApprovals(ctx.db, ctx.user.id)),
  decide: userProcedure
    .input(
      z.object({ id: z.string(), yes: z.boolean(), note: z.string().trim().max(1000).optional() }),
    )
    .mutation(async ({ ctx, input: { id, ...answer } }) => {
      if (!(await decide(ctx.db, ctx.user.id, id, answer))) throw missing("answer");
      return { id };
    }),
  /** Hands out what nobody has yet, also mail from before that was turned on. */
  handOutNow: userProcedure.input(box).mutation(async ({ ctx, input }) => {
    const found = await findMailbox(ctx.db, ctx.user.id, input.mailboxId, "manage");
    if (!found?.share) throw missing("shared mailbox");
    if (found.share.hand === "off" && !found.share.rules.length)
      throw bad("Choose first how mail is handed out.");
    return { given: await handOutNow(ctx.db, input.mailboxId) };
  }),
});
