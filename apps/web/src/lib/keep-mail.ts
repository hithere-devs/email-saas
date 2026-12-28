import { type DehydratedState, dehydrate, hydrate, type QueryClient } from "@tanstack/react-query";
import { clear, createStore, get, set } from "idb-keyval";

/*
 * Mail that stays on this device, when the person wants that. Off by default, chosen for each
 * device, and gone after a week or when they sign out.
 */

const SWITCH = "keep-mail";
const WEEK = 7 * 86_400_000;
const store = () => createStore("kept-mail", "mail");
type Kept = { at: number; userId: string; state: DehydratedState };

export const keepsMail = () => localStorage.getItem(SWITCH) === "on";
export const setKeepsMail = (on: boolean) =>
  on ? localStorage.setItem(SWITCH, "on") : localStorage.removeItem(SWITCH);
export const forgetMail = () => clear(store()).catch(() => {});

/** Only what someone reads. Nothing about sign-ins, tasks or connections. */
const worthKeeping = new Set([
  "mailboxes",
  "preferences",
  "features",
  "today",
  "threads",
  "thread",
  "counts",
  "sent",
  "sentCounts",
  "outgoing",
  "server",
  "autopilot",
  "calendar",
  "people",
]);
export function isWorthKeeping(key: readonly unknown[]) {
  const [path] = key;
  return Array.isArray(path) && worthKeeping.has(String(path[0]));
}

type User = { id: string; name: string; email: string; isAnonymous?: boolean | null };
/** Who is signed in, for when the server can't be asked. */
export async function rememberUser(user: User) {
  if (keepsMail()) await set("user", user, store()).catch(() => {});
}
export const lastUser = async () =>
  keepsMail() ? ((await get<User>("user", store()).catch(() => undefined)) ?? null) : null;

/** Puts back what was kept, then keeps up with what is read. Returns a way to stop. */
export async function startKeeping(client: QueryClient, userId: string) {
  if (!keepsMail()) return () => {};
  const kept = await get<Kept>("cache", store()).catch(() => undefined);
  if (kept && kept.userId === userId && kept.at > Date.now() - WEEK) hydrate(client, kept.state);
  else if (kept) await forgetMail();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    timer = undefined;
    if (!keepsMail()) return;
    const state = dehydrate(client, {
      shouldDehydrateQuery: (query) =>
        query.state.status === "success" && isWorthKeeping(query.queryKey),
      shouldDehydrateMutation: () => false,
    });
    set("cache", { at: Date.now(), userId, state } satisfies Kept, store()).catch(() => {});
  };
  const stop = client.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "success")
      timer ??= setTimeout(save, 4000);
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}
