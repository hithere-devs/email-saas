import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "@/lib/trpc";
import { useMailboxes } from "@/lib/use-mailboxes";
import { ConnectGmail } from "../connect-gmail";
import { FirstOther } from "../features/services/add-mailbox";
import { Logo } from "../logo";
import { OpenSample } from "../open-sample";
import { signOut } from "./settings";
import { ListSkeleton } from "./thread-list";
import { type User, Workspace } from "./workspace";

export function MailApp({ user }: { user: User }) {
  const trpc = useTRPC();
  const welcome = useQuery(trpc.welcome.queryOptions()).data;
  const canAddSample = welcome?.sampleMailbox;
  const mailboxes = useMailboxes();
  if (mailboxes.data?.length) return <Workspace user={user} boxes={mailboxes.data} />;
  return (
    <div className="desk">
      <header className="flex h-14 items-center px-5 wide:px-7">
        <Logo />
      </header>
      <main className="min-h-0 overflow-y-auto">
        {mailboxes.isPending ? (
          <ListSkeleton />
        ) : (
          <div className="column grid justify-items-start gap-4 py-16">
            {mailboxes.isError ? (
              <>
                <h1 className="flare text-3xl">Your mail did not load</h1>
                <p className="text-soft">The server may be restarting. Nothing is lost.</p>
                <button type="button" className="btn btn-go" onClick={() => mailboxes.refetch()}>
                  Try again
                </button>
              </>
            ) : (
              <>
                <h1 className="flare text-3xl">Add your first mailbox</h1>
                <p className="max-w-[60ch] text-lg text-soft">
                  {welcome?.google
                    ? "Connect Gmail and your newest mail is here in a moment. Nothing in Gmail changes until you do something."
                    : "Gmail isn't set up on this server yet. Whoever runs it can turn it on. Another mail service works without that."}
                  {canAddSample && " You can also look around with made-up mail."}
                </p>
                <span className="mt-2 flex flex-wrap items-start gap-2">
                  {welcome?.google && <ConnectGmail>Connect Gmail</ConnectGmail>}
                  {canAddSample && (
                    <OpenSample className="btn btn-line">Add the sample mailbox</OpenSample>
                  )}
                  {!user.isGuest && <FirstOther />}
                  <button type="button" className="btn btn-text" onClick={signOut}>
                    Sign out
                  </button>
                </span>
              </>
            )}
          </div>
        )}
      </main>
      <div className="field max-wide:h-14 wide:col-start-2 wide:row-span-2 wide:row-start-1" />
    </div>
  );
}
