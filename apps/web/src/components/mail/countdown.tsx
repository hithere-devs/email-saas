import { useEffect, useState } from "react";

/** How long a message can still be taken back. */
export function Countdown({ to, until }: { to: string; until: Date }) {
  const left = () => Math.max(0, Math.ceil((until.getTime() - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  // biome-ignore lint/correctness/useExhaustiveDependencies: left only reads the time it ends
  useEffect(() => {
    const timer = setInterval(() => setSeconds(left()), 250);
    return () => clearInterval(timer);
  }, [until]);
  return (
    <span>
      Sending to {to} {/* Read out once, not every second. */}
      <span aria-hidden="true">{seconds > 0 ? `in ${seconds} s` : "now"}</span>
      <span className="sr-only">soon</span>
    </span>
  );
}
