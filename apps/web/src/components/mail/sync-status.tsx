import { useMailboxes } from "@/lib/use-mailboxes";
import { ConnectGmail } from "../connect-gmail";

/** One line above the mail, only when there is something to know about the connection. */
export function SyncStatus() {
  const box = useMailboxes().data?.[0];
  if (box?.provider !== "gmail") return null;
  if (box.syncState === "reconnect")
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-5 py-2.5 wide:px-7"
      >
        <p>
          <span className="font-semibold text-ember">Gmail access has ended.</span> New mail won't
          arrive until you connect again.
        </p>
        <ConnectGmail again className="btn btn-go">
          Connect again
        </ConnectGmail>
      </div>
    );
  const text = box.failing
    ? "Gmail isn't answering. Trying again by itself."
    : box.syncState === "importing"
      ? `Bringing in older mail. ${box.importedThreads.toLocaleString()} conversations so far.`
      : null;
  if (!text) return null;
  return (
    <p role="status" className="border-b px-5 py-2 text-soft wide:px-7">
      {text}
    </p>
  );
}
