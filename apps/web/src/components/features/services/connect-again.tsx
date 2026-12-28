import { go } from "@/lib/routes";
import type { Mailbox } from "@/lib/trpc";
import { ConnectGmail } from "../../connect-gmail";
import { ConnectOutlook } from "./connect-outlook";

/** Renews the access of a mailbox, in the way of its service. */
export function ConnectAgain({ box, className }: { box: Mailbox; className?: string }) {
  if (box.provider === "gmail")
    return (
      <ConnectGmail again={box.address} className={className}>
        Connect again
      </ConnectGmail>
    );
  if (box.provider === "outlook")
    return (
      <ConnectOutlook again={box.address} className={className}>
        Connect again
      </ConnectOutlook>
    );
  return (
    <button type="button" className={className} onClick={() => go("settings", box.id)}>
      Enter the password again
    </button>
  );
}
