import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ConnectGmail } from "@/components/connect-gmail";
import { Logo } from "@/components/logo";
import { authClient } from "@/lib/auth-client";
import { coming } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { usePageTitle } from "@/lib/use-page-title";

type Invitation = {
  by: string;
  role: "read" | "answer" | "manage";
  address: string | null;
  expiresAt: string;
  mailboxes: { label: string; address: string; color: string }[];
};
const can = {
  read: "read its mail",
  answer: "read and answer its mail",
  manage: "read and answer its mail, and look after its settings and people",
};

async function ask<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new Error(answer?.message ?? "The server did not answer. Try again.");
  return answer;
}

/** Where the link of an invitation leads. The key after the # is handed over once, then forgotten. */
export function Join() {
  usePageTitle("Join a shared mailbox");
  const [key] = useState(() => {
    const given = window.location.hash.slice(1) || undefined;
    // So it does not stay in the history of this browser.
    if (given) window.history.replaceState(window.history.state, "", "/join");
    return given;
  });
  const invitation = useQuery({
    queryKey: ["invitation"],
    queryFn: () => ask<Invitation>("/api/team/invitation", { key }),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const session = useQuery({
    queryKey: ["join-session"],
    queryFn: async () => (await authClient.getSession()).data ?? null,
  });
  const data = invitation.data;
  const person =
    session.data && !("isAnonymous" in session.data.user && session.data.user.isAnonymous)
      ? session.data.user
      : null;
  const names = data?.mailboxes.map((box) => box.label || box.address) ?? [];
  return (
    <main className="grid min-h-dvh max-lg:grid-rows-[auto_1fr] lg:grid-cols-2">
      <div className="flex flex-col px-5 sm:px-8 lg:px-[5vw]">
        <span className="flex h-20 items-center self-start">
          <Logo />
        </span>
        <div className="my-auto pt-2 pb-8 lg:pb-20">
          {invitation.isError ? (
            <>
              <h1 className="flare max-w-[10em] text-[clamp(2.25rem,4.5vw,4rem)] leading-[0.98]">
                This link does not work
              </h1>
              <p role="alert" className="mt-5 max-w-[26rem] text-lg text-pretty">
                {invitation.error.message}
              </p>
            </>
          ) : data ? (
            <>
              <h1 className="flare max-w-[10em] text-[clamp(2.25rem,4.5vw,4rem)] leading-[0.98]">
                {data.by} shares {names.length > 1 ? "mailboxes" : names[0]} with you
              </h1>
              <ul className="mt-6 grid gap-2 text-lg">
                {data.mailboxes.map((box) => (
                  <li key={box.address} className="flex items-center gap-2.5">
                    <span aria-hidden="true" data-color={box.color} className="tag-dot" />
                    <span className="font-semibold [overflow-wrap:anywhere]">{box.address}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 max-w-[28rem] text-lg text-pretty text-soft">
                You will be able to {can[data.role]}. Your own mail stays yours. The invitation
                works once, until {coming(new Date(data.expiresAt)).replace(/^on /, "")}.
              </p>
            </>
          ) : (
            <p role="status" className="wait h-16 w-2/3" />
          )}
        </div>
      </div>
      <div className="field grid px-5 py-10 sm:px-8 lg:items-center lg:px-[5vw]">
        {data && !session.isPending && (
          <div className="grid w-full max-w-[25rem] gap-6">
            {person ? <JoinAs email={person.email} /> : <NewAccount invitation={data} />}
          </div>
        )}
      </div>
    </main>
  );
}

const enter = () => window.location.assign("/mail/team");

function JoinAs({ email }: { email: string }) {
  const join = useMutation({
    mutationFn: () => ask("/api/team/join", {}),
    onSuccess: enter,
  });
  return (
    <div className="grid gap-4">
      <p className="text-lg text-pretty">
        You are signed in as <span className="font-semibold">{email}</span>.
      </p>
      <button
        type="button"
        className="btn btn-go h-12 text-lg"
        disabled={join.isPending}
        onClick={() => join.mutate()}
      >
        Join
      </button>
      {join.isError && (
        <p role="alert" className="font-medium text-pretty text-ember">
          {join.error.message}
        </p>
      )}
      <button
        type="button"
        className="btn btn-text h-11"
        onClick={async () => {
          await authClient.signOut();
          window.location.assign("/join");
        }}
      >
        Use another account
      </button>
    </div>
  );
}

function NewAccount({ invitation }: { invitation: Invitation }) {
  const trpc = useTRPC();
  const { data: welcome } = useQuery(trpc.welcome.queryOptions());
  const [known, setKnown] = useState(false);
  const submit = useMutation({
    mutationFn: async (form: FormData) => {
      const email = String(form.get("email"));
      const password = String(form.get("password"));
      if (known) {
        const { error } = await authClient.signIn.email({ email, password });
        if (error) throw new Error(error.message ?? "That did not work. Try again.");
        await ask("/api/team/join", {});
      } else {
        const name = String(form.get("name"));
        const { error } = await authClient.signUp.email({ email, password, name });
        if (error)
          throw new Error(
            /private/i.test(error.message ?? "") && invitation.address
              ? `This invitation is for ${invitation.address}.`
              : (error.message ?? "That did not work. Try again."),
          );
      }
      enter();
    },
  });
  const field = "input sheet h-11 font-normal";
  return (
    <>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit.mutate(new FormData(event.currentTarget));
        }}
      >
        {!known && (
          <label className="grid gap-1.5 font-semibold">
            Your name
            <input className={field} name="name" autoComplete="name" required maxLength={100} />
          </label>
        )}
        <label className="grid gap-1.5 font-semibold">
          Your email
          <input
            className={field}
            name="email"
            type="email"
            autoComplete="email"
            defaultValue={invitation.address ?? ""}
            readOnly={Boolean(invitation.address)}
            required
          />
        </label>
        <label className="grid gap-1.5 font-semibold">
          Password
          <input
            className={field}
            name="password"
            type="password"
            autoComplete={known ? "current-password" : "new-password"}
            minLength={known ? undefined : 10}
            aria-describedby={known ? undefined : "join-password"}
            required
          />
          {!known && (
            <span id="join-password" className="font-normal text-soft">
              At least 10 characters. It is only for this app.
            </span>
          )}
        </label>
        {submit.isError && (
          <p role="alert" className="font-medium text-pretty text-ember">
            {submit.error.message}
          </p>
        )}
        <button type="submit" className="btn btn-go h-12 text-lg" disabled={submit.isPending}>
          {known ? "Sign in and join" : "Make my account and join"}
        </button>
        <button
          type="button"
          className="btn btn-text h-11"
          onClick={() => {
            setKnown(!known);
            submit.reset();
          }}
        >
          {known ? "I have no account yet" : "I already have an account"}
        </button>
      </form>
      {welcome?.google && !known && (
        <div className="grid gap-2 border-t pt-6">
          <ConnectGmail className="btn btn-line h-12 text-lg">Continue with Google</ConnectGmail>
          <p className="text-pretty text-soft">
            This also adds your own Gmail here, next to the shared mailbox. Only you see it.
          </p>
        </div>
      )}
    </>
  );
}
