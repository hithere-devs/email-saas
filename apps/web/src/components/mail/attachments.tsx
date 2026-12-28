import { Paperclip, X } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { fileSize } from "@/lib/format";
import { type MailFile, useTRPCClient } from "@/lib/trpc";
import { upload, whatFits } from "@/lib/upload";
import { LookInside } from "../features/documents/look-inside";

type Item = {
  key: string;
  name: string;
  size: number;
  /** How much has arrived, from 0 to 1. */
  progress: number;
  file?: MailFile;
  problem?: string;
  stop?: AbortController;
};

/** The files that go with one message: adding, sending them up, and taking them out again. */
export function useAttachments(initial: MailFile[], onChange?: (files: MailFile[]) => void) {
  const client = useTRPCClient();
  const [items, setItems] = useState<Item[]>(() =>
    initial.map((file) => ({ key: file.id, name: file.name, size: file.size, progress: 1, file })),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef({ items, onChange });
  latest.current.onChange = onChange;
  // Several files finish at different moments, so each change starts from the newest list.
  const update = (edit: (items: Item[]) => Item[]) => {
    const before = latest.current.items;
    const next = edit(before);
    latest.current.items = next;
    setItems(next);
    const files = done(next);
    if (files.length !== done(before).length) latest.current.onChange?.(files);
  };
  useEffect(
    () => () => {
      for (const item of latest.current.items) item.stop?.abort();
    },
    [],
  );

  const add = (files: File[]) => {
    const used = latest.current.items.reduce((sum, i) => sum + (i.problem ? 0 : i.size), 0);
    const { fits, tooLarge } = whatFits(used, files);
    setProblem(
      tooLarge.length
        ? `${tooLarge.map((file) => `${file.name} (${fileSize(file.size)})`).join(", ")} ${tooLarge.length === 1 ? "does" : "do"} not fit. One message can carry 20 MB in total. Send a link for anything larger.`
        : null,
    );
    for (const file of fits) {
      const key = crypto.randomUUID();
      const stop = new AbortController();
      const change = (patch: Partial<Item>) =>
        update((all) => all.map((item) => (item.key === key ? { ...item, ...patch } : item)));
      update((all) => [...all, { key, name: file.name, size: file.size, progress: 0, stop }]);
      upload(file, (progress) => change({ progress }), stop.signal).then(
        (saved) => change({ file: saved, progress: 1, stop: undefined }),
        (error: Error) => {
          if (error.name !== "AbortError") change({ problem: error.message, stop: undefined });
        },
      );
    }
  };
  const remove = (key: string) => {
    const item = latest.current.items.find((i) => i.key === key);
    item?.stop?.abort();
    update((all) => all.filter((i) => i.key !== key));
    setProblem(null);
    if (item?.file) client.removeFile.mutate({ id: item.file.id }).catch(() => {});
  };
  return {
    items,
    files: done(items),
    problem,
    busy: items.some((item) => !item.file && !item.problem),
    failed: items.some((item) => item.problem),
    add,
    remove,
  };
}
const done = (items: Item[]) => items.flatMap((item) => item.file ?? []);

type Attachments = ReturnType<typeof useAttachments>;

/** Lets files be dropped or pasted anywhere on a letter. */
export function FileDrop({
  add,
  className,
  children,
  ...rest
}: { add: (files: File[]) => void } & React.ComponentProps<"div">) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the button next to Send does the same
    <div
      {...rest}
      className={`relative ${className ?? ""}`}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        depth.current += 1;
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!hasFiles(event)) return;
        depth.current -= 1;
        if (depth.current <= 0) setOver(false);
      }}
      onDragOver={(event) => {
        if (hasFiles(event)) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        add([...event.dataTransfer.files]);
      }}
      onPasteCapture={(event) => {
        const files = [...event.clipboardData.files];
        // Copied text can carry a picture of itself. That is still text.
        if (!files.length || event.clipboardData.types.includes("text/plain")) return;
        event.preventDefault();
        event.stopPropagation();
        add(files);
      }}
    >
      {children}
      {over && (
        <p className="sheet pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-lg text-lg font-semibold outline-2 -outline-offset-4 outline-ink outline-dashed">
          Drop to attach
        </p>
      )}
    </div>
  );
}

export function AttachButton({ add }: { add: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="btn-icon"
        aria-label="Attach files"
        title="Attach files. You can also drop or paste them."
        onClick={() => input.current?.click()}
      >
        <Paperclip size={17} />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          add([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
    </>
  );
}

export function FileList({ attachments }: { attachments: Attachments }) {
  const { items, problem, remove } = attachments;
  if (!items.length && !problem) return null;
  return (
    <div className="mt-3">
      <ul className="grid gap-1" aria-label="Attached files">
        {items.map((item) => (
          <li key={item.key} className="relative overflow-hidden rounded-md bg-hover">
            <span className="flex items-center gap-2 py-0.5 pr-0.5 pl-2.5">
              {item.file ? (
                <a
                  className="link min-w-0 truncate"
                  href={`/api/files/${item.file.id}`}
                  download={item.name}
                >
                  {item.name}
                </a>
              ) : (
                <span className="min-w-0 truncate font-medium">{item.name}</span>
              )}
              <span className="shrink-0 text-sm text-soft">
                {item.problem || item.file
                  ? fileSize(item.size)
                  : `${Math.round(item.progress * 100)}% of ${fileSize(item.size)}`}
              </span>
              <span className="ml-auto flex shrink-0 items-center">
                {item.file && (
                  <LookInside
                    source={{ fileId: item.file.id }}
                    file={item.file}
                    className="hover:bg-line!"
                  />
                )}
                <button
                  type="button"
                  className="btn-icon size-7! hover:bg-line!"
                  aria-label={`Remove ${item.name}`}
                  title="Remove"
                  onClick={() => remove(item.key)}
                >
                  <X size={12} weight="bold" />
                </button>
              </span>
            </span>
            {item.problem && (
              <p role="alert" className="px-2.5 pb-1.5 text-sm font-medium text-ember">
                {item.problem}
              </p>
            )}
            {!item.file && !item.problem && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-go transition-transform duration-200"
                style={{ transform: `scaleX(${item.progress})` }}
              />
            )}
          </li>
        ))}
      </ul>
      {problem && (
        <p role="alert" className="mt-1.5 text-sm font-medium text-ember">
          {problem}
        </p>
      )}
    </div>
  );
}
