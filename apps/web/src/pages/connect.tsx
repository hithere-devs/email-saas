import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ConnectGmail, googleProblem } from "@/components/connect-gmail";
import { CalendarConnected } from "@/components/features/calendar/connect";
import { ConnectOutlook, microsoftProblem } from "@/components/features/services/connect-outlook";
import { Logo } from "@/components/logo";
import { afterSignIn } from "@/lib/app-request";
import { saveMailbox } from "@/lib/scope";
import { useTRPC } from "@/lib/trpc";
import { usePageTitle } from "@/lib/use-page-title";

/** Where Google and Microsoft send people back to, after they gave access to mail or a calendar. */
export const Connect = () =>
  new URLSearchParams(window.location.search).get("for") === "calendar" ? (
    <CalendarConnected />
  ) : (
    <ConnectMail />
  );

/** Adds the mailbox, then opens it. */
function ConnectMail() {
  const [{ outlook, refused }] = useState(() => {
    const search = new URLSearchParams(window.location.search);
    const outlook = search.get("service") === "outlook";
    const problem = outlook ? microsoftProblem : googleProblem;
    return { outlook, refused: problem(search.get("error")) };
  });
  const name = outlook ? "Outlook" : "Gmail";
  usePageTitle(`Connecting ${name}`);
  const trpc = useTRPC();
  const added = {
    onSuccess: ({ id }: { id: string }) => {
      // The mailbox that was just added is the one in view.
      saveMailbox(id);
      window.location.replace(afterSignIn("/mail/today"));
    },
  };
  const gmail = useMutation(trpc.connectGmail.mutationOptions(added));
  const microsoft = useMutation(trpc.services.connectOutlook.mutationOptions(added));
  const { mutate, error } = outlook ? microsoft : gmail;
  const started = useRef(false);
  useEffect(() => {
    if (refused || started.current) return;
    started.current = true;
    mutate();
  }, [refused, mutate]);
  const problem = refused ?? error?.message;
  return (
    <main className="field grid min-h-dvh content-start justify-items-start gap-5 px-5 py-6 sm:px-8 lg:px-[5vw]">
      <Logo />
      <h1 className="flare mt-[18vh] max-w-[12em] text-[clamp(2.5rem,5vw,4.75rem)] leading-[0.98]">
        {problem ? `${name} isn't connected` : `Connecting your ${name}`}
      </h1>
      {problem ? (
        <>
          <p role="alert" className="max-w-[34rem] text-lg text-pretty">
            {problem}
          </p>
          <span className="flex flex-wrap items-start gap-2">
            {outlook ? (
              <ConnectOutlook>Try again</ConnectOutlook>
            ) : (
              <ConnectGmail>Try again</ConnectGmail>
            )}
            <Link to="/mail/$place" params={{ place: "today" }} className="btn btn-line">
              Go to my mail
            </Link>
          </span>
        </>
      ) : (
        <p role="status" className="wait text-lg">
          Your newest mail will be here in a moment.
        </p>
      )}
    </main>
  );
}
