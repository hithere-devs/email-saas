import { useMemo, useRef, useState } from "react";
import { cleanPlain, framedDocument, hasRemoteImages, isDesigned } from "@/lib/clean-html";
import { fitFrame } from "@/lib/fit-frame";
import { usePreferences } from "@/lib/use-preferences";

export function EmailBody({ html }: { html: string }) {
  const designed = isDesigned(html);
  const plain = useMemo(() => (designed ? "" : cleanPlain(html)), [designed, html]);
  if (designed) return <DesignedEmail html={html} />;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: cleanPlain keeps bare structure only
  return <div className="letter" dangerouslySetInnerHTML={{ __html: plain }} />;
}

/** Shows designed mail in a frame that cannot run scripts, submit forms or reach the app. */
function DesignedEmail({ html }: { html: string }) {
  const { remoteImages } = usePreferences();
  const [asked, setAsked] = useState(false);
  const showImages = asked || remoteImages === "always";
  const [height, setHeight] = useState(240);
  const observer = useRef<ResizeObserver | null>(null);
  const source = useMemo(() => framedDocument(html, showImages), [html, showImages]);
  const blocked = !showImages && hasRemoteImages(html);
  return (
    <div className="grid gap-3">
      {blocked && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-soft">
          Images are hidden, because loading them can tell the sender you opened this.
          <button type="button" className="link text-ink" onClick={() => setAsked(true)}>
            Show images
          </button>
        </p>
      )}
      <iframe
        title="Email content"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={source}
        className="w-full rounded-md border bg-white"
        style={{ height }}
        onLoad={(event) => {
          const page = event.currentTarget.contentDocument;
          if (!page?.body) return;
          const measure = () => setHeight(Math.min(Math.max(fitFrame(page), 40), 20_000));
          measure();
          observer.current?.disconnect();
          observer.current = new ResizeObserver(measure);
          observer.current.observe(page.body);
        }}
      />
    </div>
  );
}
