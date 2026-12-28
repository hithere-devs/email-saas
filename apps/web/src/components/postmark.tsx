import { useId } from "react";

const waves = [0, 1, 2, 3];
const wave = (y: number) => `M104 ${y} q11 -9 22 0 t22 0 t22 0 t22 0`;

/** A cancellation mark with a real date in it, stamped when a lane is empty. */
export function Postmark({ date, className }: { date: Date; className?: string }) {
  const id = useId();
  const day = date.toLocaleDateString("en-GB", { day: "2-digit" });
  const month = date.toLocaleDateString("en-GB", { month: "short" }).toUpperCase();
  return (
    <svg viewBox="0 0 196 112" className={className} aria-hidden="true" fill="none">
      <circle cx="56" cy="56" r="52" stroke="currentColor" strokeWidth="2.5" />
      <circle cx="56" cy="56" r="34" stroke="currentColor" strokeWidth="1.5" />
      <path id={`${id}-top`} d="M15 56 a41 41 0 0 1 82 0" />
      <path id={`${id}-bottom`} d="M10 56 a46 46 0 0 0 92 0" />
      <g
        fill="currentColor"
        fontSize="10.5"
        fontWeight="700"
        letterSpacing="1.6"
        textAnchor="middle"
      >
        <text>
          <textPath href={`#${id}-top`} startOffset="50%">
            HITHERE MAIL
          </textPath>
        </text>
        <text>
          <textPath href={`#${id}-bottom`} startOffset="50%">
            ALL CLEAR
          </textPath>
        </text>
        <text x="56" y="55" fontSize="22" letterSpacing="0">
          {day}
        </text>
        <text x="57" y="70" fontSize="11">
          {month}
        </text>
      </g>
      {waves.map((n) => (
        <path key={n} d={wave(32 + n * 16)} stroke="currentColor" strokeWidth="2.5" />
      ))}
    </svg>
  );
}

/** The same mark, reduced to a logo. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 34 22" className={className} aria-hidden="true" fill="none">
      <circle cx="11" cy="11" r="9" stroke="currentColor" strokeWidth="2.5" />
      <path
        d="M7.5 11.5 l2.5 2.5 l4.5 -5.5"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M22 7 q2.5 -2 5 0 t5 0 M23 11 q2.25 -2 4.5 0 t4.5 0 M22 15 q2.5 -2 5 0 t5 0"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
