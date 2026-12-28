import { useEffect, useRef } from "react";
import { useDesk } from "./desk";

/** A panel on your side, with its heading and a way out. */
export function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  const { close } = useDesk();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      aria-label={title}
      className="min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-10 wide:px-10 wide:pt-3"
    >
      <div className="mb-6 flex items-center justify-between">
        <h2 ref={heading} tabIndex={-1} className="flare text-2xl outline-none">
          {title}
        </h2>
        <button type="button" className="btn btn-text -mr-2 px-2" onClick={close}>
          Close{" "}
          <span aria-hidden="true" className="key max-wide:hidden">
            Esc
          </span>
        </button>
      </div>
      {children}
    </section>
  );
}
