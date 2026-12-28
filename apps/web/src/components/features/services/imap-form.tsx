import { ArrowSquareOut, CaretDown } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import clsx from "clsx";
import { useId, useState } from "react";
import { type LookedUp, type Servers, useTRPC } from "@/lib/trpc";
import { ConnectGmail } from "../../connect-gmail";
import { ConnectOutlook } from "./connect-outlook";

type Server = Servers["imap"];
type Draft = {
  service: string;
  login: string;
  servers: Servers;
  savesSent: boolean;
  help: NonNullable<LookedUp>["help"];
};

const guess = (address: string): Draft => {
  const domain = address.split("@")[1] ?? "";
  return {
    service: "",
    login: address,
    servers: {
      imap: { host: `imap.${domain}`, port: 993, tls: "tls" },
      smtp: { host: `smtp.${domain}`, port: 465, tls: "tls" },
    },
    savesSent: false,
    help: null,
  };
};

const Problem = ({ children }: { children: React.ReactNode }) => (
  <p role="alert" className="max-w-[62ch] font-medium text-pretty text-ember">
    {children}
  </p>
);

/**
 * Adds a mailbox from any service. It asks for the address first and finds out the rest, so most
 * people only see one more question. With `again` it renews one that is here already.
 */
export function ImapForm({
  again,
  can,
  turnOn = false,
  onDone,
  onCancel,
}: {
  again?: { address: string; login: string; service: string; servers: Servers; savesSent: boolean };
  /** What else is on offer, for addresses that are better off with it. */
  can: { gmail: boolean; outlook: boolean };
  turnOn?: boolean;
  onDone: (id: string) => void;
  onCancel?: () => void;
}) {
  const trpc = useTRPC();
  const id = useId();
  const [address, setAddress] = useState(again?.address ?? "");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<Draft | null>(again ? { ...again, help: null } : null);
  const [found, setFound] = useState<LookedUp>(null);
  const [byHand, setByHand] = useState(false);
  const look = useMutation(
    trpc.services.lookUp.mutationOptions({
      onSuccess: (answer, input) => {
        setFound(answer);
        if (answer?.instead) return;
        setByHand(!answer?.servers);
        const start = guess(input.address);
        setDraft(
          answer?.servers
            ? {
                service: answer.name,
                login: answer.login,
                servers: answer.servers,
                savesSent: answer.savesSent,
                help: answer.help,
              }
            : { ...start, help: answer?.help ?? null },
        );
      },
    }),
  );
  const connect = useMutation(
    trpc.services.connectImap.mutationOptions({ onSuccess: (added) => onDone(added.id) }),
  );
  const startOver = () => {
    setDraft(null);
    setFound(null);
    connect.reset();
    look.reset();
  };
  const setServer = (kind: keyof Servers, server: Server) =>
    draft && setDraft({ ...draft, servers: { ...draft.servers, [kind]: server } });

  if (!draft)
    return (
      <form
        className="grid max-w-[30rem] gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          look.mutate({ address: address.trim() });
        }}
      >
        <label className="grid gap-1.5 font-semibold">
          Email address
          <input
            className="input sheet h-11 font-normal"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            // biome-ignore lint/a11y/noAutofocus: the person just asked for this form
            autoFocus
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
              setFound(null);
            }}
          />
        </label>
        {found?.instead && (
          <Instead
            found={found}
            can={can}
            onPassword={
              found.servers
                ? () => {
                    const { name: service, login, servers, savesSent, help } = found;
                    if (servers) setDraft({ service, login, servers, savesSent, help });
                  }
                : undefined
            }
          />
        )}
        {look.isError && <Problem>{look.error.message}</Problem>}
        <span className="flex flex-wrap gap-2">
          {!found?.instead && (
            <button type="submit" className="btn btn-go" disabled={look.isPending}>
              {look.isPending ? "Finding its settings" : "Continue"}
            </button>
          )}
          {onCancel && (
            <button type="button" className="btn btn-text" onClick={onCancel}>
              Not now
            </button>
          )}
        </span>
      </form>
    );

  const { servers, help } = draft;
  return (
    <form
      className="grid max-w-[34rem] gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const { service, login, savesSent } = draft;
        connect.mutate({
          address: address.trim(),
          password,
          name: name.trim() || undefined,
          service,
          login,
          servers,
          savesSent,
          turnOn,
        });
      }}
    >
      <p className="text-lg">
        <span className="font-semibold">{address}</span>
        {draft.service && <span className="text-soft"> at {draft.service}</span>}
        {!again && (
          <button type="button" className="link ml-3 text-base" onClick={startOver}>
            Change
          </button>
        )}
      </p>
      {!again && !found && (
        <p className="max-w-[62ch] text-pretty text-soft">
          Its settings could not be found by themselves. The ones below are a guess. Your mail
          service shows the right ones on its help pages, under IMAP and SMTP.
        </p>
      )}
      {help && (
        <p className="max-w-[62ch] text-pretty text-soft">
          {help.text}{" "}
          {help.url && (
            <a className="link text-ink" href={help.url} target="_blank" rel="noopener noreferrer">
              Open that page
              <ArrowSquareOut size={14} className="ml-1 inline" aria-hidden="true" />
            </a>
          )}
        </p>
      )}
      <label className="grid gap-1.5 font-semibold">
        {help ? "App password" : "Password"}
        <input
          className="input sheet h-11 font-normal"
          type="password"
          // Not the password of this app, so the browser should not fill that one in.
          autoComplete="new-password"
          required
          // biome-ignore lint/a11y/noAutofocus: the one thing that is left to fill in
          autoFocus
          aria-describedby={`${id}-safe`}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <span id={`${id}-safe`} className="font-normal text-soft">
          Kept encrypted on this server and never shown again.
        </span>
      </label>
      {!again && (
        <label className="grid gap-1.5 font-semibold">
          Your name, as others see it
          <input
            className="input sheet h-11 font-normal"
            autoComplete="name"
            maxLength={100}
            placeholder="Leave empty for the name of your account"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      )}
      <div>
        <button
          type="button"
          className="btn btn-text -ml-3"
          aria-expanded={byHand}
          onClick={() => setByHand(!byHand)}
        >
          Servers
          <CaretDown
            size={12}
            weight="bold"
            className={clsx("transition-transform", byHand && "rotate-180")}
            aria-hidden="true"
          />
        </button>
        {byHand && (
          <div className="mt-2 grid gap-5">
            <ServerFields
              title="Incoming mail, IMAP"
              ports={{ tls: 993, starttls: 143 }}
              server={servers.imap}
              onChange={(server) => setServer("imap", server)}
            />
            <ServerFields
              title="Outgoing mail, SMTP"
              ports={{ tls: 465, starttls: 587 }}
              server={servers.smtp}
              onChange={(server) => setServer("smtp", server)}
            />
            <label className="grid gap-1.5 font-semibold">
              Name to sign in with
              <input
                className="input sheet h-11 font-normal"
                required
                autoCapitalize="none"
                spellCheck={false}
                value={draft.login}
                onChange={(event) => setDraft({ ...draft, login: event.target.value })}
              />
            </label>
          </div>
        )}
      </div>
      {connect.isError && <Problem>{connect.error.message}</Problem>}
      <span className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-go" disabled={connect.isPending}>
          {connect.isPending ? "Checking the connection" : again ? "Save and connect" : "Connect"}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-text" onClick={onCancel}>
            {again ? "Cancel" : "Not now"}
          </button>
        )}
      </span>
    </form>
  );
}

const kinds = [
  ["tls", "Encrypted from the start (TLS)"],
  ["starttls", "Encrypted after hello (STARTTLS)"],
] as const;

function ServerFields({
  title,
  ports,
  server,
  onChange,
}: {
  title: string;
  /** The usual port of each kind of encryption. */
  ports: Record<Server["tls"], number>;
  server: Server;
  onChange: (server: Server) => void;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1.5 font-semibold">{title}</legend>
      <div className="flex gap-2">
        <input
          className="input sheet h-11 min-w-0 flex-1"
          aria-label={`${title}: server`}
          required
          autoCapitalize="none"
          spellCheck={false}
          value={server.host}
          onChange={(event) => onChange({ ...server, host: event.target.value })}
        />
        <input
          className="input sheet h-11 w-24!"
          aria-label={`${title}: port`}
          type="number"
          inputMode="numeric"
          min={1}
          max={65535}
          required
          value={server.port || ""}
          onChange={(event) => onChange({ ...server, port: Number(event.target.value) })}
        />
      </div>
      <select
        aria-label={`${title}: encryption`}
        className="input sheet h-11"
        value={server.tls}
        onChange={(event) => {
          const tls = event.target.value as Server["tls"];
          // The port goes along, unless it is a special one.
          const usual = Object.values(ports).includes(server.port);
          onChange({ ...server, tls, port: usual ? ports[tls] : server.port });
        }}
      >
        {kinds.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </fieldset>
  );
}

/** For addresses where a password is not the way in. */
function Instead({
  found,
  can,
  onPassword,
}: {
  found: NonNullable<LookedUp>;
  can: { gmail: boolean; outlook: boolean };
  onPassword?: () => void;
}) {
  if (found.instead === "none")
    return (
      <Problem>
        {found.name} can't be added. {found.help?.text}
      </Problem>
    );
  const google = found.instead === "gmail";
  return (
    <div className="grid justify-items-start gap-3">
      <p className="max-w-[62ch] text-pretty">
        {google
          ? "This address is at Google, which lets this app in without a password."
          : "This address is at Microsoft, which only lets apps in through its own sign-in page."}
        {!(google ? can.gmail : can.outlook) &&
          (google
            ? " That isn't set up on this server."
            : " That isn't set up on this server yet. Whoever runs it can turn it on. The guide for Other mail services says how.")}
      </p>
      {google
        ? can.gmail && <ConnectGmail>Continue with Google</ConnectGmail>
        : can.outlook && <ConnectOutlook>Continue with Microsoft</ConnectOutlook>}
      {onPassword && (
        <button type="button" className="link" onClick={onPassword}>
          Use an app password instead
        </button>
      )}
    </div>
  );
}
