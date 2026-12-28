import { lazy, Suspense, useState } from "react";
import { useFeatures } from "@/lib/use-features";
import { canLook } from "./kinds";

const Viewer = lazy(() => import("./viewer").then((m) => ({ default: m.Viewer })));
export type Source = { attachmentId: string } | { fileId: string };

/** Opens what is in a file, without leaving the mail. Shows nothing for files that can't be read. */
export function LookInside({
  source,
  file,
  className = "",
}: {
  source: Source;
  file: { name: string; mimeType: string; size: number };
  className?: string;
}) {
  const documents = useFeatures()?.documents;
  const [open, setOpen] = useState(false);
  if (!documents?.on || !canLook(file, documents.settings)) return null;
  return (
    <>
      <button
        type="button"
        className={`btn btn-text shrink-0 px-2! text-ink! ${className}`}
        aria-label={`Look inside ${file.name}`}
        onClick={() => setOpen(true)}
      >
        Look inside
      </button>
      {open && (
        <Suspense fallback={null}>
          <Viewer source={source} name={file.name} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
