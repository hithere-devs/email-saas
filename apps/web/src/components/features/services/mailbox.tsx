import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { serviceName, useIsPaused } from "@/lib/mail-service";
import { go } from "@/lib/routes";
import { type Mailbox, type ServiceMailbox, useTRPC } from "@/lib/trpc";
import { Options, Setting } from "../../mail/controls";
import { ImapForm } from "./imap-form";

/** Everything that is special about a mailbox at Outlook or another service. */
export function ServiceMailboxSettings({ box }: { box: Mailbox }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const isPaused = useIsPaused();
  const input = { id: box.id };
  const queryKey = trpc.services.mailbox.queryKey(input);
  const { data } = useQuery(
    trpc.services.mailbox.queryOptions(input, {
      // The list of folders is there after the first look.
      refetchInterval: (query) => (query.state.data?.folders.length ? 30_000 : 3000),
    }),
  );
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey });
    queryClient.invalidateQueries({ queryKey: trpc.mailboxes.queryKey() });
  };
  const update = useMutation(
    trpc.services.updateMailbox.mutationOptions({
      onMutate: ({ id: _, chosen, mode, ...patch }) => {
        const before = queryClient.getQueryData(queryKey);
        if (before)
          queryClient.setQueryData(queryKey, {
            ...before,
            ...patch,
            mode: chosen ? "chosen" : (mode ?? before.mode),
            folders: before.folders.map((f) =>
              chosen && !f.fixed ? { ...f, watched: chosen.includes(f.id) } : f,
            ),
          });
        return { before };
      },
      onError: (error, _input, context) => {
        if (context?.before) queryClient.setQueryData(queryKey, context.before);
        toast(error.message);
      },
      onSettled: refresh,
    }),
  );
  const said = (words: string) => ({
    onSuccess: () => {
      toast(words);
      refresh();
    },
    onError: (error: { message: string }) => void toast(error.message),
  });
  const now = useMutation(trpc.services.syncNow.mutationOptions(said("Looking for new mail")));
  const again = useMutation(
    trpc.services.lookAgain.mutationOptions(said("Going through every folder again")),
  );
  if (!data) return null;
  const change = (patch: Omit<Parameters<typeof update.mutate>[0], "id">) =>
    update.mutate({ ...input, ...patch });
  const name = serviceName(box);
  const paused = isPaused(box);
  return (
    <>
      <h2 className="flare mt-14 text-2xl">At {name}</h2>
      <p className="mt-1.5 mb-5 max-w-[62ch] text-pretty text-soft">
        What comes in from there, and where things go when you file them here.
      </p>
      {paused && (
        <Setting
          title="Paused"
          text="Nothing comes in or goes out, because Other mail services is off. The mail that is here stays."
        >
          <button type="button" className="btn btn-line" onClick={() => go("settings", "services")}>
            Turn it on
          </button>
        </Setting>
      )}
      <Folders data={data} onChange={change} />
      {box.archiveOnDone && <DoneTo data={data} name={name} onChange={change} />}
      <Setting title="When you throw mail away" text="Here it always moves to Trash." below>
        <Options
          label="When you throw mail away"
          options={
            [
              [false, `Also move it to the trash at ${name}`],
              [true, "Leave it where it is there"],
            ] as const
          }
          value={data.leaveTrash}
          onChange={(leaveTrash) => change({ leaveTrash })}
        />
      </Setting>
      {box.provider === "imap" && (
        <Setting
          title="A copy of what you send"
          text={
            data.sentCopy === "auto"
              ? data.savesSent
                ? `${name} puts sent mail in its Sent folder by itself, so nothing is added.`
                : "Sent mail is put in the Sent folder there, so you find it in every app."
              : data.sentCopy === "never"
                ? "Nothing is added. If the service does not do it itself, sent mail is only here."
                : "Always added. If you see sent mail twice there, choose By itself."
          }
          below
        >
          <Options
            label="A copy of what you send"
            options={
              [
                ["auto", "By itself"],
                ["always", "Always add it"],
                ["never", "Never add it"],
              ] as const
            }
            value={data.sentCopy}
            onChange={(sentCopy) => change({ sentCopy })}
          />
        </Setting>
      )}
      <Connection box={box} data={data} onSaved={refresh} />
      <Setting
        title="Look for mail"
        text="Going through everything again also brings in older mail, as far back as you chose under Other mail services. Nothing is lost or doubled."
        below
      >
        <span className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-line"
            disabled={now.isPending || paused}
            onClick={() => now.mutate(input)}
          >
            Look now
          </button>
          <button
            type="button"
            className="btn btn-line"
            disabled={again.isPending || paused || box.syncState !== "ready"}
            onClick={() => again.mutate(input)}
          >
            Go through everything again
          </button>
        </span>
      </Setting>
    </>
  );
}

type Change = (patch: {
  mode?: "all" | "main" | "chosen";
  chosen?: string[];
  doneTo?: string | null;
}) => void;

function Folders({ data, onChange }: { data: ServiceMailbox; onChange: Change }) {
  const others = data.folders.filter((f) => !f.fixed);
  const always = data.folders.filter((f) => f.fixed && f.watched);
  const watched = others.filter((f) => f.watched).map((f) => f.id);
  return (
    <Setting
      title="Folders that come in"
      text={
        always.length
          ? `${always.map((f) => f.name).join(", ")} always come in. Junk and drafts never do.`
          : "Junk and drafts never come in."
      }
      below
    >
      <Options
        label="Folders that come in"
        options={
          [
            ["all", "Every folder"],
            ["main", "Only the usual ones"],
            ["chosen", "The ones I pick"],
          ] as const
        }
        value={data.mode}
        onChange={(mode) =>
          onChange(mode === "chosen" ? { chosen: watched } : { mode, chosen: undefined })
        }
      />
      {data.mode === "chosen" && (
        <ul className="mt-4 max-h-80 overflow-y-auto border-y" aria-label="Folders">
          {others.map((folder) => (
            <li key={folder.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-hover">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-go"
                  checked={folder.watched}
                  onChange={(event) =>
                    onChange({
                      chosen: event.target.checked
                        ? [...watched, folder.id]
                        : watched.filter((id) => id !== folder.id),
                    })
                  }
                />
                <span className="min-w-0 truncate">{folder.name}</span>
              </label>
            </li>
          ))}
          {!others.length && <li className="py-3 text-soft">There are no other folders.</li>}
        </ul>
      )}
    </Setting>
  );
}

function DoneTo({
  data,
  name,
  onChange,
}: {
  data: ServiceMailbox;
  name: string;
  onChange: Change;
}) {
  const places = data.folders.filter(
    (f) => f.role === "archive" || f.role === "all" || f.role === "other",
  );
  const archive = places.find((f) => f.role === "archive") ?? places.find((f) => f.role === "all");
  return (
    <Setting
      title="Folder for finished mail"
      text={`Mail you mark done moves there at ${name}.`}
      below
    >
      <select
        aria-label="Folder for finished mail"
        className="input h-11 max-w-[26rem]"
        value={data.doneTo ?? ""}
        onChange={(event) => onChange({ doneTo: event.target.value || null })}
      >
        <option value="" className="bg-sheet text-ink">
          {archive ? `The archive (${archive.name})` : "A new folder called Archive"}
        </option>
        {places
          .filter((f) => f !== archive)
          .map((f) => (
            <option key={f.id} value={f.id} className="bg-sheet text-ink">
              {f.name}
            </option>
          ))}
      </select>
    </Setting>
  );
}

function Connection({
  box,
  data,
  onSaved,
}: {
  box: Mailbox;
  data: ServiceMailbox;
  onSaved: () => void;
}) {
  const [asked, setAsked] = useState(false);
  const { servers } = data;
  if (!servers) return null;
  const lost = box.syncState === "reconnect";
  const open = asked || lost;
  return (
    <Setting
      title={lost ? "Enter the password again" : "Password and servers"}
      text={
        lost
          ? (data.problem ?? `${data.name} no longer lets this app in.`)
          : `Signs in as ${data.login} at ${[...new Set([servers.imap.host, servers.smtp.host])].join(" and ")}.`
      }
      below={open}
    >
      {open ? (
        <ImapForm
          again={{
            address: box.address,
            login: data.login,
            service: data.name,
            servers,
            savesSent: data.savesSent,
          }}
          can={{ gmail: false, outlook: false }}
          onDone={() => {
            setAsked(false);
            toast(`${box.label} is connected`);
            onSaved();
          }}
          onCancel={lost ? undefined : () => setAsked(false)}
        />
      ) : (
        <button type="button" className="btn btn-line" onClick={() => setAsked(true)}>
          Change
        </button>
      )}
    </Setting>
  );
}
