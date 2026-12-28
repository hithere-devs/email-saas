import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { currentUser } from "../auth";
import { getDb } from "../db";

export async function createContext(request: Request) {
  return { db: getDb(), user: await currentUser(request) };
}

const t = initTRPC.context<typeof createContext>().create({ transformer: superjson });

export const router = t.router;
export const publicProcedure = t.procedure;
export const userProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to continue." });
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const missing = (what: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `That ${what} no longer exists.` });
/** Something the person can put right. The message is shown to them. */
export const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
