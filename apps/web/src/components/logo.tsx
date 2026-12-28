/** Two sides, with one request reaching over to yours. */
export function Mark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        d="M4 0h9v24H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z"
        style={{ fill: "light-dark(#551c50, #a4629d)" }}
      />
      <path
        d="M13 0h7a4 4 0 0 1 4 4v16a4 4 0 0 1-4 4h-7V14H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h6V0Z"
        style={{ fill: "light-dark(#a9cc6f, #c6de9d)" }}
      />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5 text-lg whitespace-nowrap">
      <Mark />
      <span className="flare tracking-normal">Hithere Mail</span>
    </span>
  );
}
