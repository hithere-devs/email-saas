import type { FullMessage, SentMail } from "./trpc";

const times = (n: number) => (n === 1 ? "" : n === 2 ? " twice" : ` ${n} times`);

/** The state of a sent email in a word or two. */
export function stateName(mail: Pick<SentMail, "state" | "opens">) {
  const names: Record<SentMail["state"], string> = {
    failed: "Not delivered",
    delayed: "Delayed",
    answered: "Answered",
    clicked: "Clicked",
    opened: `Opened${times(mail.opens)}`,
    delivered: "Delivered",
    sent: "Sent",
  };
  return names[mail.state];
}
/** When that happened. */
export const stateTime = (mail: SentMail) =>
  (mail.state === "answered"
    ? mail.answeredAt
    : mail.state === "clicked"
      ? mail.lastClickedAt
      : mail.state === "opened"
        ? mail.lastOpenedAt
        : null) ?? mail.sentAt;

type Step = { text: string; at?: Date; trouble?: boolean; note?: boolean };
type Followed = Pick<FullMessage, "sentAt" | "to" | "cc" | "delivery" | "tracking">;
const SETTLED = 3 * 60_000;
const SHOWN = 8;

/** Everything that happened to a sent email, in order, claiming no more than what is known. */
export function history(mail: Followed, answeredAt: Date | null = null, now = new Date()): Step[] {
  const { tracking, delivery } = mail;
  const several = mail.to.length + mail.cc.length > 1;
  const steps: Step[] = [{ text: "Sent", at: mail.sentAt }];
  for (const { address, state, reason, at } of delivery)
    steps.push({
      text: `${state === "failed" ? "Not delivered" : "Delayed"}${several ? ` to ${address}` : ""}. ${reason}.`,
      at: new Date(at),
      trouble: state === "failed",
    });
  if (!delivery.length && now.getTime() - mail.sentAt.getTime() > SETTLED)
    steps.push({ text: "Delivered. No mail server reported a problem." });

  const events = tracking?.events ?? [];
  if (events.length > SHOWN)
    steps.push({ text: `${events.length - SHOWN} earlier opens and clicks`, note: true });
  for (const { kind, url, at } of events.slice(-SHOWN))
    steps.push({
      text:
        kind === "open"
          ? several
            ? "Opened by one of them"
            : "Opened"
          : `Clicked ${url?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") ?? "a link"}`,
      at,
    });
  if (answeredAt) steps.push({ text: "Answered", at: answeredAt });

  if (!tracking) {
    if (!answeredAt)
      steps.push({ text: "This one is not tracked, so opens are unknown.", note: true });
  } else if (!events.length && tracking.autoLoadedAt)
    steps.push({
      text: "Their mail app loads pictures by itself, so opens can't be seen.",
      note: true,
    });
  else if (!events.length && !answeredAt) steps.push({ text: "Not opened yet", note: true });
  return steps;
}

type News = { kind: "open" | "click"; subject: string; to: { name: string; address: string }[] };
/** One line for what just happened, however much it was. */
export function newsLine(news: News[]) {
  const last = news.at(-1);
  if (!last) return null;
  const emails = new Set(news.map((n) => `${n.subject}\n${n.to.map((p) => p.address)}`));
  const clicked = news.some((n) => n.kind === "click");
  if (emails.size > 1)
    return clicked
      ? `${emails.size} of your emails were opened or clicked`
      : `${emails.size} of your emails were opened`;
  const [first] = last.to;
  const who = last.to.length === 1 && first ? first.name.split(" ")[0] || first.address : "Someone";
  return `${who} ${clicked ? "clicked a link in" : "opened"} "${last.subject}"`;
}
