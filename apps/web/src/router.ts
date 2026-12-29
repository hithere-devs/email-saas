import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from "@tanstack/react-router";
import { afterSignIn, keepAppRequest } from "@/lib/app-request";
import { authClient } from "@/lib/auth-client";
import { keepsMail, lastUser, rememberUser } from "@/lib/keep-mail";
import { NotFound, PageError, Root } from "@/pages/root";

async function session() {
  const { data, error } = await authClient.getSession({
    // With mail kept on this device, there is something to show when the server takes too long.
    fetchOptions: keepsMail() ? { timeout: 4000 } : {},
  });
  if (error) throw new Error("The server did not answer.");
  return data;
}

const root = createRootRoute({ component: Root, notFoundComponent: NotFound });

const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: lazyRouteComponent(() => import("@/pages/home"), "Home"),
});

const signIn = createRoute({
  getParentRoute: () => root,
  path: "/sign-in",
  beforeLoad: async () => {
    keepAppRequest();
    if (!(await session())) return;
    const next = afterSignIn("");
    if (next) return void window.location.replace(next);
    throw redirect({ to: "/mail/$place", params: { place: "today" } });
  },
  component: lazyRouteComponent(() => import("@/pages/sign-in"), "SignIn"),
});

const connect = createRoute({
  getParentRoute: () => root,
  path: "/connect",
  beforeLoad: async () => {
    if (!(await session())) throw redirect({ to: "/sign-in" });
  },
  component: lazyRouteComponent(() => import("@/pages/connect"), "Connect"),
});

/** Another app, such as Claude, asks to use someone's mail. */
const allow = createRoute({
  getParentRoute: () => root,
  path: "/allow",
  beforeLoad: async () => {
    if (!(await session())) throw redirect({ to: "/sign-in" });
  },
  component: lazyRouteComponent(() => import("@/pages/allow"), "Allow"),
});

/** Where the link of an invitation to a shared mailbox leads. Its key comes after a #. */
const join = createRoute({
  getParentRoute: () => root,
  path: "/join",
  component: lazyRouteComponent(() => import("@/pages/join"), "Join"),
});

/** What stays open beside the mail: a task, and in it one of its lists or a question of its. */
type Beside = { task?: string; list?: string; call?: string };
const word = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** Checks who is signed in once, then stays mounted while people move between conversations. */
const mail = createRoute({
  getParentRoute: () => root,
  path: "/mail",
  validateSearch: (search: Record<string, unknown>): Beside => ({
    task: word(search.task),
    list: word(search.list),
    call: word(search.call),
  }),
  loader: async () => {
    // Without a connection, mail that was kept on this device can still be read.
    const found = await session().catch(async (error) => {
      const user = await lastUser();
      if (!user) throw error;
      return { user };
    });
    if (!found) throw redirect({ to: "/sign-in" });
    rememberUser(found.user);
    return { user: found.user };
  },
  staleTime: Number.POSITIVE_INFINITY,
  component: lazyRouteComponent(() => import("@/pages/mail"), "Mail"),
});
const mailIndex = createRoute({
  getParentRoute: () => mail,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/mail/$place", params: { place: "today" }, replace: true });
  },
});
const mailPlace = createRoute({ getParentRoute: () => mail, path: "$place" });
const mailThread = createRoute({ getParentRoute: () => mail, path: "$place/$threadId" });

export const router = createRouter({
  routeTree: root.addChildren([
    home,
    signIn,
    connect,
    allow,
    join,
    mail.addChildren([mailIndex, mailPlace, mailThread]),
  ]),
  defaultErrorComponent: PageError,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
