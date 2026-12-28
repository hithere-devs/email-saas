import { useOnline } from "@/lib/phone";
import { ConnectGmail } from "../connect-gmail";
import { useDesk } from "./desk";
import { Tag } from "./mailbox";

/** One line for each mailbox in view, only when there is something to know about its connection. */
export function SyncStatus() {
  const { boxes, only } = useDesk();
  const shown = (only ? [only] : boxes).filter((box) => box.provider === "gmail");
  const name = (box: (typeof boxes)[number]) =>
    boxes.length > 1 && <Tag box={box} className="mr-2" />;
  const online = useOnline();
  if (!online)
    return (
      <p role="status" className="border-b px-5 py-2 text-soft wide:px-7">
        <span className="font-semibold text-ink">No connection.</span> You see what was loaded
        before. Changes are saved when it is back.
      </p>
    );
  return shown.map((box) => {
    if (box.syncState === "reconnect")
      return (
        <div
          key={box.id}
          role="alert"
          className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-5 py-2.5 wide:px-7"
        >
          <p>
            {name(box)}
            <span className="font-semibold text-ember">Gmail access has ended.</span> New mail won't
            arrive until{" "}
            {box.ownerName
              ? `${box.ownerName} connects it again.`
              : `you connect ${boxes.length > 1 ? `${box.address} ` : ""}again.`}
          </p>
          {box.right === "own" && (
            <ConnectGmail again={box.address} className="btn btn-go">
              Connect again
            </ConnectGmail>
          )}
        </div>
      );
    const text = box.failing
      ? "Gmail isn't answering. Trying again by itself."
      : box.syncState === "importing"
        ? `Bringing in older mail. ${box.importedThreads.toLocaleString()} conversations so far.`
        : null;
    return (
      text && (
        <p key={box.id} role="status" className="border-b px-5 py-2 text-soft wide:px-7">
          {name(box)}
          {text}
        </p>
      )
    );
  });
}
