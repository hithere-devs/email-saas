import { File } from "@phosphor-icons/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { shortTime } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useFeatures } from "@/lib/use-features";
import { useDesk } from "../../mail/desk";
import { MailboxTag } from "../../mail/mailbox";

/** Files whose words match, below the mail that does. Opens the conversation the file came with. */
export function FileHits({ term, onOpen }: { term: string; onOpen: (threadId: string) => void }) {
  const trpc = useTRPC();
  const { scope } = useDesk();
  const documents = useFeatures()?.documents;
  const { data } = useQuery(
    trpc.documents.search.queryOptions(
      { query: term, ...scope },
      {
        enabled: Boolean(documents?.on && documents.settings.inSearch) && term.length > 1,
        placeholderData: keepPreviousData,
      },
    ),
  );
  if (!data?.length || !documents?.on || term.length < 2) return null;
  return (
    <Command.Group heading="Inside files">
      {data.map((hit) => (
        <Command.Item
          key={hit.attachmentId}
          value={`file ${hit.attachmentId}`}
          className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 rounded-md px-3 py-2 data-[selected=true]:bg-hover"
          onSelect={() => onOpen(hit.threadId)}
        >
          <span className="flex min-w-0 items-center gap-1.5 font-semibold">
            <File size={15} className="shrink-0 text-soft" aria-hidden="true" />
            <span className="truncate">{hit.name}</span>
            {hit.part && <span className="shrink-0 text-sm font-normal text-soft">{hit.part}</span>}
          </span>
          <span className="text-sm text-soft">{shortTime(new Date(hit.sentAt))}</span>
          <span className="col-span-2 truncate text-sm text-soft">
            <MailboxTag id={hit.mailboxId} className="mr-1.5" />
            {hit.excerpt}
          </span>
        </Command.Item>
      ))}
    </Command.Group>
  );
}
