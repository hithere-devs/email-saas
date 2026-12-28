import { createHmac, timingSafeEqual } from "node:crypto";
import { type Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { currentUser } from "../../auth";
import { getDb } from "../../db";
import { authSecret, env } from "../../env";
import { acceptInvite, claimInvite as claim, InviteProblem, lookAtInvite } from "./invite";

/*
 * How an invited person gets in. The link holds its key after a #, so it is never sent along by
 * itself and never ends up in a log. The page hands it over once, and from then on it is in a cookie
 * that scripts cannot read. That cookie also comes back with the answer from Google, which is a
 * visit from another site, so signing up with Google works like signing up with a password.
 */

const COOKIE = "hithere_invitation";
const MINUTES = 30;
const sign = (key: string) =>
  createHmac("sha256", authSecret()).update(`invitation ${key}`).digest("base64url");

const seal = (key: string) => `${key}.${sign(key)}`;
function open(value: string | undefined) {
  const [key = "", mark = ""] = value?.split(".") ?? [];
  const wanted = Buffer.from(sign(key));
  const given = Buffer.from(mark);
  return key && wanted.length === given.length && timingSafeEqual(wanted, given) ? key : null;
}
function keyIn(headers: Headers | undefined) {
  const found = headers?.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];
  return open(found && decodeURIComponent(found));
}

type NewPerson = { email: string; isAnonymous?: unknown };

/** Whether this new account comes with an invitation that works. Then nobody else can use it. */
export async function claimInvite(person: NewPerson, headers: Headers | undefined) {
  const key = keyIn(headers);
  // Visitors who only look around are never invited.
  if (!key || person.isAnonymous) return false;
  return claim(getDb(), key, person.email);
}

/** Lets a new account into the mailboxes it was invited to, in the same request that made it. */
export async function joinWith(
  person: NewPerson & { id: string },
  headers: Headers | undefined,
): Promise<void> {
  const key = keyIn(headers);
  if (!key || person.isAnonymous) return;
  try {
    await acceptInvite(getDb(), key, person);
  } catch (error) {
    // On an open server the account stands by itself. The page then says what is wrong.
    if (!(error instanceof InviteProblem)) throw error;
  }
}

const remember = (c: Context, value: string, minutes: number) =>
  setCookie(c, COOKIE, value, {
    httpOnly: true,
    sameSite: "Lax",
    secure: env().APP_URL.startsWith("https:"),
    path: "/api",
    maxAge: minutes * 60,
  });

const opened = z.object({ key: z.string().min(20).max(100).optional() });

export const teamDoor = new Hono()
  /** Shows an invitation. With a key it is also kept, for signing up or joining a moment later. */
  .post("/invitation", async (c) => {
    const input = opened.safeParse(await c.req.json().catch(() => null));
    const key = (input.success && input.data.key) || open(getCookie(c, COOKIE));
    const found = key ? await lookAtInvite(getDb(), key) : null;
    if (!key || !found) {
      remember(c, "", 0);
      return c.json({ message: "This invitation no longer works. Ask for a new one." }, 404);
    }
    remember(c, seal(key), MINUTES);
    c.header("Cache-Control", "no-store");
    return c.json(found);
  })
  /** Joins with an account that is already signed in. */
  .post("/join", async (c) => {
    const person = await currentUser(c.req.raw);
    if (!person) return c.json({ message: "Sign in to continue." }, 401);
    const key = open(getCookie(c, COOKIE));
    try {
      if (!key || ("isAnonymous" in person && person.isAnonymous))
        throw new InviteProblem(
          key
            ? "You are looking around with sample mail. Sign out and make an account first."
            : "This invitation no longer works. Ask for a new one.",
        );
      const joined = await acceptInvite(getDb(), key, person);
      remember(c, "", 0);
      return c.json(joined);
    } catch (error) {
      if (error instanceof InviteProblem) return c.json({ message: error.message }, 400);
      throw error;
    }
  });
