import { GoogleLogo } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { useTRPC } from "@/lib/trpc";
import { usePageTitle } from "@/lib/use-page-title";
import { googleProblem } from "../../connect-gmail";
import { Logo } from "../../logo";
import { useRefreshCalendar, useSources } from "./hooks";

const BACK = "/connect?for=calendar";

/** Asks Google for the calendar of one address. Mail access is asked for again along with it. */
export function ConnectGoogle({
  address,
  children,
  className = "btn btn-line",
}: {
  address?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const { data } = useSources();
  const connect = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.linkSocial({
        provider: "google",
        callbackURL: BACK,
        errorCallbackURL: BACK,
        scopes: data?.scopes,
        ...(address && { loginHint: address }),
      });
      if (error) throw new Error(error.message);
      // Keep the button busy until Google opens.
      await new Promise(() => {});
    },
  });
  return (
    <span className="inline-flex max-w-full flex-col gap-2">
      <button
        type="button"
        className={`${className} max-w-full`}
        disabled={connect.isPending || !data}
        onClick={() => connect.mutate()}
      >
        <GoogleLogo size={17} weight="bold" aria-hidden="true" className="shrink-0" />
        <span className="truncate">{connect.isPending ? "Opening Google" : children}</span>
      </button>
      {connect.isError && (
        <span role="alert" className="font-medium text-ember">
          Google did not open. Try again in a moment.
        </span>
      )}
    </span>
  );
}

/** Every way to get a calendar in here. */
export function AddCalendar() {
  const trpc = useTRPC();
  const refresh = useRefreshCalendar();
  const { data } = useSources();
  const [adding, setAdding] = useState<"address" | "own" | null>(null);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const done = () => {
    setAdding(null);
    setText("");
    setName("");
    refresh();
  };
  const feed = useMutation(trpc.calendar.addFeed.mutationOptions({ onSuccess: done }));
  const own = useMutation(trpc.calendar.addOwn.mutationOptions({ onSuccess: done }));
  if (!data) return null;
  const error = feed.error ?? own.error;
  return (
    <div className="grid w-full justify-items-start gap-3">
      <div className="flex max-w-full flex-wrap items-start gap-2">
        {data.google && (
          <>
            {data.canAdd.map((address) => (
              <ConnectGoogle key={address} address={address} className="btn btn-go">
                Google Calendar of {address}
              </ConnectGoogle>
            ))}
            <ConnectGoogle>
              {data.canAdd.length || data.sources.some((s) => s.kind === "google")
                ? "Another Google account"
                : "Connect Google Calendar"}
            </ConnectGoogle>
          </>
        )}
        <button
          type="button"
          className="btn btn-line"
          aria-expanded={adding === "address"}
          onClick={() => setAdding("address")}
        >
          Add by address
        </button>
        <button
          type="button"
          className="btn btn-line"
          aria-expanded={adding === "own"}
          onClick={() => setAdding("own")}
        >
          Keep one in this app
        </button>
      </div>
      {data.google && (
        <p className="max-w-[62ch] text-pretty text-soft">
          Google asks for your mail again together with the calendar. Leave every box ticked, so
          both keep working. This app can then see and change events, and nothing else in your
          calendar.
        </p>
      )}
      {adding && (
        <form
          className="grid w-full max-w-[34rem] gap-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (adding === "address") feed.mutate({ url: text, name: name || undefined });
            else own.mutate({ name });
          }}
        >
          {adding === "address" && (
            <label className="grid gap-1.5">
              <span className="font-medium">Address of the calendar</span>
              <input
                className="input"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://...ics"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              <span className="text-pretty text-soft">
                Most calendars have a private address that ends in .ics. In Google it is called
                "Secret address in iCal format", in Outlook "ICS". It is kept encrypted, and the
                calendar is only read.
              </span>
            </label>
          )}
          <label className="grid gap-1.5">
            <span className="font-medium">Name{adding === "address" && ", if you like"}</span>
            <input
              className="input"
              maxLength={100}
              placeholder={adding === "own" ? "My calendar" : ""}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="font-medium text-pretty text-ember">
              {error.message}
            </p>
          )}
          <span className="flex gap-2">
            <button
              type="submit"
              className="btn btn-go"
              disabled={
                feed.isPending ||
                own.isPending ||
                (adding === "address" ? text.trim().length < 8 : !name.trim())
              }
            >
              {feed.isPending ? "Reading it" : "Add it"}
            </button>
            <button type="button" className="btn btn-text" onClick={() => setAdding(null)}>
              Cancel
            </button>
          </span>
        </form>
      )}
    </div>
  );
}

/** Where Google sends people back to after they were asked for their calendar. */
export function CalendarConnected() {
  usePageTitle("Connecting your calendar");
  const trpc = useTRPC();
  const [refused] = useState(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    return code === "access_denied"
      ? "You stopped at Google, so no calendar was connected. Your mail works as before."
      : googleProblem(code);
  });
  const { mutate, data, error } = useMutation(
    trpc.calendar.connectGoogle.mutationOptions({
      onSuccess: ({ lostMail }) => {
        if (!lostMail.length) window.location.replace("/mail/settings/calendar");
      },
    }),
  );
  const started = useRef(false);
  useEffect(() => {
    if (refused || started.current) return;
    started.current = true;
    mutate();
  }, [refused, mutate]);
  const lost = data?.lostMail ?? [];
  const problem =
    refused ??
    error?.message ??
    (lost.length
      ? `The calendar is connected, but the box for mail was not ticked. ${lost.join(" and ")} can't get new mail until you connect it again under Mailboxes.`
      : null);
  return (
    <main className="field grid min-h-dvh content-start justify-items-start gap-5 px-5 py-6 sm:px-8 lg:px-[5vw]">
      <Logo />
      <h1 className="flare mt-[18vh] max-w-[12em] text-[clamp(2.5rem,5vw,4.75rem)] leading-[0.98]">
        {problem
          ? lost.length
            ? "One thing is missing"
            : "No calendar yet"
          : "Connecting your calendar"}
      </h1>
      {problem ? (
        <>
          <p role="alert" className="max-w-[38rem] text-lg text-pretty">
            {problem}
          </p>
          <span className="flex flex-wrap items-start gap-2">
            {lost.length ? (
              <a className="btn btn-go" href="/mail/settings/mailboxes">
                Open Mailboxes
              </a>
            ) : (
              <ConnectGoogle className="btn btn-go">Try again</ConnectGoogle>
            )}
            <a className="btn btn-line" href="/mail/settings/calendar">
              Calendar settings
            </a>
          </span>
        </>
      ) : (
        <p role="status" className="wait text-lg">
          Your events will be here in a moment.
        </p>
      )}
    </main>
  );
}
