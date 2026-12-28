import { type Paragraph, paragraphsOf, piecesOf } from "@/lib/agent";
import type { Task } from "@/lib/trpc";

type Sources = Task["sources"];

/** What the agent wrote. Always shown as words, whatever it contains, with links that can be opened. */
export function AnswerLines({
  text,
  sources,
  numbers,
  onOpenThread,
}: {
  text: string;
  sources: Sources;
  /** Which number each conversation has, in the order the answer names them. */
  numbers: Map<string, number>;
  onOpenThread: (id: string) => void;
}) {
  const words = (line: string) =>
    piecesOf(line).map((piece) => {
      if ("text" in piece) {
        if (piece.look === "bold")
          return (
            <strong key={piece.at} className="font-semibold">
              {piece.text}
            </strong>
          );
        if (piece.look === "code") return <code key={piece.at}>{piece.text}</code>;
        return <span key={piece.at}>{piece.text}</span>;
      }
      if ("url" in piece)
        return (
          <a
            key={piece.at}
            href={piece.url}
            target="_blank"
            rel="noopener noreferrer"
            title={piece.url}
          >
            {piece.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}
          </a>
        );
      if ("file" in piece)
        return (
          <a key={piece.at} href={`/api/files/${piece.file}`} download>
            Download the file
          </a>
        );
      const source = sources.find((s) => s.ref === piece.ref);
      return (
        source && (
          <button
            key={piece.at}
            type="button"
            className="ml-0.5 rounded-sm px-0.5 align-[0.15em] text-xs font-bold underline underline-offset-2 hover:bg-hover"
            title={source.subject}
            aria-label={`Open ${source.subject}`}
            onClick={() => onOpenThread(source.threadId)}
          >
            {numbers.get(source.ref)}
          </button>
        )
      );
    });
  const block = ({ at, kind, lines }: Paragraph) => {
    // The words of an answer that is still being written only grow, so the place is a safe key.
    const items = lines.map((line, i) => ({ key: `${at}-${i}`, line }));
    if (kind === "text")
      return (
        <p key={at} className="text-pretty">
          {items.map(({ key, line }, i) => (
            <span key={key}>
              {i > 0 && <br />}
              {words(line)}
            </span>
          ))}
        </p>
      );
    const List = kind === "bullets" ? "ul" : "ol";
    return (
      <List key={at}>
        {items.map(({ key, line }) => (
          <li key={key}>{words(line)}</li>
        ))}
      </List>
    );
  };
  return <div className="letter">{paragraphsOf(text).map(block)}</div>;
}

/** The conversations an answer names, in order, each once. */
export function namedMail(text: string, sources: Sources) {
  const refs = [...text.matchAll(/\[mail:([\w-]{8})\]/g)].map((m) => m[1] ?? "");
  return [...new Set(refs)].flatMap((ref) => sources.find((s) => s.ref === ref) ?? []);
}

export function MailLinks({
  mail,
  onOpenThread,
}: {
  mail: Sources;
  onOpenThread: (id: string) => void;
}) {
  if (!mail.length) return null;
  return (
    <ul className="-mx-3 mt-2" aria-label="The mail this is about">
      {mail.map((source, index) => (
        <li key={source.ref}>
          <button
            type="button"
            className="flex w-full items-baseline gap-2.5 rounded-md px-3 py-1 text-left hover:bg-hover"
            onClick={() => onOpenThread(source.threadId)}
          >
            <span className="w-3 shrink-0 text-xs font-bold">{index + 1}</span>
            <span className="min-w-0 truncate">
              {source.subject}
              <span className="ml-2 text-soft">{source.from}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
