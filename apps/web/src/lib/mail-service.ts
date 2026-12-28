import type { Mailbox } from "./trpc";
import { useFeatures } from "./use-features";

/** What the person calls the service behind a mailbox. */
export const serviceName = (box: Pick<Mailbox, "provider" | "service">) =>
  box.provider === "gmail" ? "Gmail" : (box.service ?? "Your mail service");

export const isReal = (box: Pick<Mailbox, "provider">) => box.provider !== "sample";
/** Outlook and the others are only looked after while their feature is on. */
export const isOther = (box: Pick<Mailbox, "provider">) =>
  box.provider === "outlook" || box.provider === "imap";

export function useIsPaused() {
  const features = useFeatures();
  return (box: Pick<Mailbox, "provider">) => isOther(box) && features?.services.on === false;
}
