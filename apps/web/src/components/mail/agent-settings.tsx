import { CaretRight, Trash } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { format } from "date-fns";
import { useId, useState } from "react";
import { toast } from "sonner";
import { columnLabel } from "@/lib/agent";
import { plural } from "@/lib/format";
import { type Known, useTRPC, useTRPCClient } from "@/lib/trpc";
import { usePreferences, useUpdatePreferences } from "@/lib/use-preferences";
import { useAgent } from "@/lib/use-tasks";
import { ToolFacts } from "./approval";
import { MoreChoices, Options, Setting, Switch, SwitchSetting } from "./controls";

const asks = [
  [
    "always",
    "Before it changes anything",
    "Also before it files mail, stars it or snoozes it. Reading and writing drafts go on without you.",
  ],
  [
    "sending",
    "Before something leaves or lasts",
    "Sending, deleting, new rules, planned work and things to remember wait for you. It files and stars mail by itself, and you can undo that.",
  ],
  [
    "never",
    "Only when something is new",
    "It also sends and deletes by itself. New addresses, tools and skills still wait for you. So does everything that leaves after it has read mail from strangers or a web page.",
  ],
] as const;

const limits = [
  [500_000, "500,000"],
  [2_000_000, "2 million"],
  [10_000_000, "10 million"],
  [0, "No limit"],
] as const;

const hourName = (hour: number) =>
  hour === 24 ? "midnight" : format(new Date(2020, 0, 1, hour), "haaa");
const hours = Array.from({ length: 25 }, (_, hour) => hour);

export function AgentPage() {
  const trpc = useTRPC();
  const { data: ai } = useQuery(trpc.server.queryOptions());
  const { data: agent } = useAgent();
  const preferences = usePreferences();
  const { mutate } = useUpdatePreferences();
  const { sendPerDay, sendFromHour, sendToHour, sendWeekends } = preferences;
  return (
    <>
      <Title text="How much it does by itself, and what it works with.">Agent and AI</Title>
      <Setting title="When it asks you first" below>
        <div role="radiogroup" aria-label="When it asks you first" className="-mx-4 grid gap-1">
          {asks.map(([value, name, text]) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-3 rounded-lg px-4 py-3 hover:bg-hover has-checked:field has-focus-visible:outline-2 has-focus-visible:outline-ink"
            >
              <input
                type="radio"
                name="agent-asks"
                className="mt-1 size-4 shrink-0 accent-go outline-none"
                checked={preferences.agentAsks === value}
                onChange={() => mutate({ agentAsks: value })}
              />
              <span>
                <span className="block text-lg font-semibold">{name}</span>
                <span className="block text-pretty text-soft">{text}</span>
              </span>
            </label>
          ))}
        </div>
      </Setting>
      <SwitchSetting
        title="A second reader before anything leaves"
        text="Compares every email it wrote with what you asked for and the sources. Mistakes go back to be corrected. What is left, you see before you say yes."
        on={preferences.agentChecks}
        onChange={(agentChecks) => mutate({ agentChecks })}
      />
      <Setting
        title="How much one task may use"
        text="It stops there and asks whether to go on. Counted in tokens, which is what an AI service charges for. A short question takes about 20,000."
        below
      >
        <Options
          label="How much one task may use"
          options={limits}
          value={
            (limits.some(([n]) => n === preferences.agentTokens)
              ? preferences.agentTokens
              : 2_000_000) as 0
          }
          onChange={(agentTokens) => mutate({ agentTokens })}
        />
      </Setting>
      <SwitchSetting
        title="Learn from what I change"
        text="When you change a text that was written for you, the next ones follow that. You can read and edit what it learned on the page of each mailbox."
        on={preferences.learnEdits}
        onChange={(learnEdits) => mutate({ learnEdits })}
      />
      <Setting
        title="Pace for many emails"
        text={`More than 10 emails at once leave one by one, so they are not taken for spam. 500 would take ${plural(Math.ceil(500 / sendPerDay), "day")}.`}
        below
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-lg">
          At most
          <PerDay key={sendPerDay} value={sendPerDay} onSave={(n) => mutate({ sendPerDay: n })} />a
          day, from
          <Hour
            label="First hour"
            value={sendFromHour}
            from={0}
            to={23}
            onChange={(from) =>
              mutate({ sendFromHour: from, sendToHour: Math.max(sendToHour, from + 1) })
            }
          />
          to
          <Hour
            label="Last hour"
            value={sendToHour}
            from={sendFromHour + 1}
            to={24}
            onChange={(to) => mutate({ sendFromHour, sendToHour: to })}
          />
        </div>
      </Setting>
      <SwitchSetting
        title="Send on weekends"
        text="Off means they wait until Monday."
        on={sendWeekends}
        onChange={(on) => mutate({ sendWeekends: on })}
      />
      <MoreChoices title="What it runs on">
        <p className="mb-5 max-w-[62ch] text-pretty text-soft">
          Set by whoever runs this server, in its .env file.
        </p>
        <Setting
          title="Model for the agent"
          text={
            agent && !agent.model
              ? "No model is connected, so tasks are off."
              : "It plans and uses tools. A stronger model finishes longer work and makes fewer mistakes."
          }
        >
          <Name>{agent && (agent.model ?? "Not connected")}</Name>
        </Setting>
        <Setting
          title="Searching the web"
          text={
            agent && !agent.webSearch ? (
              <>
                It can open pages you name, but not look for new ones. To turn this on, set{" "}
                <code>SEARCH_URL</code>, <code>BRAVE_API_KEY</code> or <code>TAVILY_API_KEY</code>{" "}
                in .env. The README says how.
              </>
            ) : (
              "For finding people, companies and facts that are not in your mail."
            )
          }
        >
          <Name>{agent && (agent.webSearch ? "On" : "Off")}</Name>
        </Setting>
        <Setting
          title="Reading, sorting and writing"
          text={
            ai && !ai.chat
              ? "No model is connected. Mail is sorted by simple rules, and ready answers are off."
              : "Used by autopilot and for ready answers."
          }
        >
          <Name>{ai && (ai.chat ?? "Not connected")}</Name>
        </Setting>
        <Setting
          title="Search by meaning"
          text={
            ai && !ai.embeddings
              ? "Without a model for this, search matches words."
              : "Finds mail about the same thing, even when the words are different."
          }
        >
          <Name>{ai && (ai.embeddings ?? "Not connected")}</Name>
        </Setting>
      </MoreChoices>
    </>
  );
}

const Name = ({ children }: { children?: React.ReactNode }) => (
  <span className="font-semibold break-all">{children}</span>
);

export const Title = ({ children, text }: { children: string; text?: string }) => (
  <>
    <h1 className="flare text-3xl">{children}</h1>
    <p className="mt-2 mb-7 max-w-[62ch] text-lg text-pretty text-soft">{text}</p>
  </>
);

function PerDay({ value, onSave }: { value: number; onSave: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  const save = () => {
    const n = Math.round(Number(text));
    if (!text.trim() || !Number.isFinite(n)) return setText(String(value));
    const fits = Math.max(1, Math.min(2000, n));
    setText(String(fits));
    if (fits !== value) onSave(fits);
  };
  return (
    <input
      type="number"
      inputMode="numeric"
      aria-label="Most emails a day"
      min={1}
      max={2000}
      className="input w-24!"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => event.key === "Enter" && save()}
    />
  );
}

function Hour({
  label,
  value,
  from,
  to,
  onChange,
}: {
  label: string;
  value: number;
  from: number;
  to: number;
  onChange: (hour: number) => void;
}) {
  return (
    <select
      aria-label={label}
      className="input w-auto! pr-2!"
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {hours
        .filter((hour) => hour >= from && hour <= to)
        .map((hour) => (
          <option key={hour} value={hour} className="bg-sheet text-ink">
            {hourName(hour)}
          </option>
        ))}
    </select>
  );
}

function useKnown() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const queryKey = trpc.agentKnows.queryKey();
  // The agent can learn something while this page is open.
  const query = useQuery(trpc.agentKnows.queryOptions(undefined, { refetchInterval: 15_000 }));
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const failed = (error: Error) => void toast(error.message);
  const forget = useMutation({
    mutationFn: (what: { kind: "memory" | "skill" | "tool" | "connection"; id: string }) =>
      client.forget.mutate(what),
    onError: failed,
    onSettled: refresh,
  });
  /** Removes it, and offers to put it back when that can be done from what is known here. */
  const forgetWithUndo = (
    what: { kind: "memory" | "skill"; id: string },
    words: string,
    restore: () => Promise<unknown>,
  ) =>
    forget.mutate(what, {
      onSuccess: () =>
        toast(words, {
          duration: 8000,
          action: {
            label: "Undo",
            onClick: () => {
              restore().then(refresh, failed);
            },
          },
        }),
    });
  const change = (edit: (known: Known) => Known) =>
    queryClient.setQueryData(queryKey, (known) => known && edit(known));
  return { ...query, client, refresh, forget, forgetWithUndo, change, failed };
}

function NotLoaded({ isError, refetch }: { isError: boolean; refetch: () => void }) {
  if (!isError)
    return (
      <div className="grid gap-3" role="status" aria-label="Loading">
        <span className="wait h-5 w-1/2" />
        <span className="wait h-5 w-2/3" />
      </div>
    );
  return (
    <div className="grid justify-items-start gap-3">
      <p className="font-medium text-ember">This did not load.</p>
      <button type="button" className="btn btn-line" onClick={refetch}>
        Try again
      </button>
    </div>
  );
}

const Head = ({ title, text }: { title: string; text: string }) => (
  <>
    <h2 className="flare text-2xl">{title}</h2>
    <p className="mt-1.5 mb-4 max-w-[62ch] text-pretty text-soft">{text}</p>
  </>
);

export function MemoryPage() {
  const known = useKnown();
  const { data, client, refresh, forgetWithUndo } = known;
  const [text, setText] = useState("");
  const [writing, setWriting] = useState(false);
  const add = useMutation({
    mutationFn: (fact: string) => client.addMemory.mutate({ text: fact }),
    onSuccess: () => setText(""),
    onError: known.failed,
    onSettled: refresh,
  });
  return (
    <>
      <Title text="Used in every task, for all your mailboxes. What an email or a web page says is never saved here by itself.">
        Memory and skills
      </Title>
      <Head
        title="What it remembers"
        text="Facts and wishes, in short sentences. What only one mailbox should know is on that mailbox's own page."
      />
      {!data ? (
        <NotLoaded isError={known.isError} refetch={known.refetch} />
      ) : (
        <>
          <form
            className="flex items-center gap-2 rounded-md border border-soft pr-1 pl-3 focus-within:outline-2 focus-within:outline-ink"
            onSubmit={(event) => {
              event.preventDefault();
              if (text.trim()) add.mutate(text.trim());
            }}
          >
            <input
              aria-label="Something to remember"
              className="h-10 min-w-0 flex-1 bg-transparent text-lg outline-none"
              placeholder="I write to customers with Sie, and to colleagues with du"
              maxLength={400}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <button type="submit" className="btn btn-line" disabled={!text.trim() || add.isPending}>
              Remember it
            </button>
          </form>
          <ul className="mt-4 border-t">
            {data.memories.map((memory) => (
              <li key={memory.id} className="flex items-start gap-4 border-b py-2.5">
                <span className="min-w-0 flex-1 pt-1 text-lg leading-snug text-pretty break-words">
                  {memory.text}
                </span>
                <button
                  type="button"
                  className="btn-icon -mr-2"
                  aria-label={`Forget: ${memory.text}`}
                  title="Forget this"
                  onClick={() =>
                    forgetWithUndo({ kind: "memory", id: memory.id }, "Forgotten", () =>
                      client.addMemory.mutate({ text: memory.text }),
                    )
                  }
                >
                  <Trash size={16} />
                </button>
              </li>
            ))}
            {!data.memories.length && (
              <li className="border-b py-3 text-soft">
                Nothing yet. You can also say "remember that" in any task.
              </li>
            )}
          </ul>
          <div className="mt-12">
            <Head
              title="Skills"
              text="Ways of working it follows when they fit, with what you liked and corrected. It offers to save one after work you may want again."
            />
            <ul className="border-t">
              {data.skills.map((skill) => (
                <Fold key={skill.id} name={skill.name} text={skill.description}>
                  <SkillForm
                    key={skill.updatedAt.getTime()}
                    skill={skill}
                    known={known}
                    onRemove={() =>
                      forgetWithUndo({ kind: "skill", id: skill.id }, "Skill removed", () =>
                        client.saveSkill.mutate({
                          name: skill.name,
                          description: skill.description,
                          instructions: skill.instructions,
                        }),
                      )
                    }
                  />
                </Fold>
              ))}
              {!data.skills.length && !writing && (
                <li className="border-b py-3 text-soft">None yet.</li>
              )}
            </ul>
            {writing ? (
              <div className="mt-5">
                <SkillForm known={known} onDone={() => setWriting(false)} />
              </div>
            ) : (
              <button type="button" className="btn btn-line mt-4" onClick={() => setWriting(true)}>
                Write a skill
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

/** A row that opens in place to show the rest of it. */
function Fold({
  name,
  text,
  aside,
  children,
}: {
  name: string;
  text: React.ReactNode;
  /** A control that stays reachable while the row is closed. */
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className="border-b">
      <div className="flex items-center gap-4">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          className="-ml-3 flex min-w-0 flex-1 items-start gap-2.5 rounded-md px-3 py-3 text-left hover:bg-hover"
          onClick={() => setOpen(!open)}
        >
          <CaretRight
            size={13}
            weight="bold"
            aria-hidden="true"
            className={clsx("mt-1.5 shrink-0 text-soft transition-transform", open && "rotate-90")}
          />
          <span className="min-w-0">
            <span className="block text-lg font-semibold break-words">{name}</span>
            <span className="block text-pretty break-words text-soft">{text}</span>
          </span>
        </button>
        {aside}
      </div>
      <div id={id} hidden={!open} className="pt-1 pb-6 pl-6">
        {open && children}
      </div>
    </li>
  );
}

type Tools = ReturnType<typeof useKnown>;

function SkillForm({
  skill,
  known,
  onDone,
  onRemove,
}: {
  skill?: Known["skills"][number];
  known: Tools;
  onDone?: () => void;
  onRemove?: () => void;
}) {
  const start = {
    name: skill?.name ?? "",
    description: skill?.description ?? "",
    instructions: skill?.instructions ?? "",
  };
  const [draft, setDraft] = useState(start);
  const save = useMutation({
    mutationFn: () => known.client.saveSkill.mutate({ id: skill?.id, ...draft }),
    onSuccess: () => {
      toast("Skill saved");
      onDone?.();
    },
    onSettled: known.refresh,
  });
  const dirty = (Object.keys(start) as (keyof typeof start)[]).some((k) => draft[k] !== start[k]);
  const whole = Object.values(draft).every((words) => words.trim());
  const field = (key: keyof typeof start, maxLength: number) => ({
    maxLength,
    value: draft[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft({ ...draft, [key]: event.target.value }),
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (whole) save.mutate();
      }}
    >
      <label className="grid gap-1 font-semibold">
        Name
        <input className="input font-normal" {...field("name", 60)} />
      </label>
      <label className="grid gap-1 font-semibold">
        When to use it
        <input
          className="input font-normal"
          placeholder="When I ask for an offer to a new customer"
          {...field("description", 200)}
        />
      </label>
      <label className="grid gap-1 font-semibold">
        What to do
        <textarea
          className="input field-sizing-content min-h-32 resize-none leading-normal font-normal"
          {...field("instructions", 8000)}
        />
      </label>
      {save.isError && (
        <p role="alert" className="font-medium text-ember">
          {save.error.message}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {(dirty || !skill) && (
          <>
            <button
              type="submit"
              className="btn btn-go"
              disabled={!whole || !dirty || save.isPending}
            >
              Save
            </button>
            <button
              type="button"
              className="btn btn-text"
              onClick={() => (skill ? setDraft(start) : onDone?.())}
            >
              {skill ? "Put it back" : "Cancel"}
            </button>
          </>
        )}
        {onRemove && !dirty && (
          <button type="button" className="btn btn-line" onClick={onRemove}>
            Remove this skill
          </button>
        )}
      </div>
    </form>
  );
}

/** Asks once more in place, for things that cannot be put back. */
function RemoveButton({
  what,
  busy,
  onRemove,
}: {
  what: string;
  busy: boolean;
  onRemove: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" className="btn btn-line" onClick={() => setAsking(true)}>
        Remove
      </button>
    );
  return (
    <span className="flex flex-wrap gap-1">
      <button type="button" className="btn btn-go" disabled={busy} onClick={onRemove}>
        Remove {what} for good
      </button>
      <button type="button" className="btn btn-text" onClick={() => setAsking(false)}>
        Keep it
      </button>
    </span>
  );
}

export function ToolsPage() {
  const known = useKnown();
  const { data, client, change, refresh, forget } = known;
  const switchTool = useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) => client.updateTool.mutate(input),
    onMutate: ({ id, enabled }) =>
      change((k) => ({
        ...k,
        tools: k.tools.map((tool) => (tool.id === id ? { ...tool, enabled } : tool)),
      })),
    onError: known.failed,
    onSettled: refresh,
  });
  return (
    <>
      <Title text="What it can use besides your mail. New ones are only added with your yes.">
        Tools and services
      </Title>
      {!data ? (
        <NotLoaded isError={known.isError} refetch={known.refetch} />
      ) : (
        <>
          <Head
            title="Connected services"
            text="Other programs it can work in, such as a calendar or a customer list. A service needs an address that speaks MCP."
          />
          <ul className="border-t">
            {data.connections.map((connection) => (
              <Connection key={connection.id} connection={connection} known={known} />
            ))}
            {!data.connections.length && (
              <li className="border-b py-3 text-soft">None connected.</li>
            )}
          </ul>
          <Connect known={known} names={data.connections.map((c) => c.name)} />

          <div className="mt-14">
            <Head
              title="Tools it made"
              text="Small programs it wrote for something it could not do. Each runs closed off, and reaches only the addresses you agreed to."
            />
            <ul className="border-t">
              {data.tools.map((tool) => (
                <Fold
                  key={tool.id}
                  name={columnLabel(tool.name)}
                  text={tool.description}
                  aside={
                    <Switch
                      label={`Use the tool ${columnLabel(tool.name)}`}
                      on={tool.enabled}
                      onChange={(enabled) => switchTool.mutate({ id: tool.id, enabled })}
                    />
                  }
                >
                  <ToolFacts
                    hosts={tool.hosts}
                    inputs={Object.entries(tool.inputs)}
                    code={tool.code}
                  />
                  <div className="mt-5">
                    <RemoveButton
                      what="this tool"
                      busy={forget.isPending}
                      onRemove={() => forget.mutate({ kind: "tool", id: tool.id })}
                    />
                  </div>
                </Fold>
              ))}
              {!data.tools.length && (
                <li className="border-b py-3 text-pretty text-soft">
                  None yet. When a task needs something it can't do, it writes a tool and shows you
                  the code first.
                </li>
              )}
            </ul>
          </div>
        </>
      )}
    </>
  );
}

const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url);

function Connection({
  connection,
  known,
}: {
  connection: Known["connections"][number];
  known: Tools;
}) {
  const { client, change, refresh, forget } = known;
  const { id, name, url, enabled, trusted, hasKey } = connection;
  const update = useMutation({
    mutationFn: (patch: { enabled?: boolean; trusted?: string[] }) =>
      client.updateConnection.mutate({ id, ...patch }),
    onMutate: (patch) =>
      change((k) => ({
        ...k,
        connections: k.connections.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      })),
    onError: known.failed,
    onSettled: refresh,
  });
  return (
    <Fold
      name={columnLabel(name)}
      text={`${hostOf(url)}${hasKey ? ", with a key" : ""}${trusted.length ? `, ${plural(trusted.length, "tool")} without asking` : ""}`}
      aside={
        <Switch
          label={`Use ${columnLabel(name)}`}
          on={enabled}
          onChange={(on) => update.mutate({ enabled: on })}
        />
      }
    >
      <ServiceTools
        id={id}
        trusted={trusted}
        onChange={(next) => update.mutate({ trusted: next })}
      />
      <p className="mt-5 mb-3 max-w-[62ch] text-pretty text-soft">
        <span className="break-all">{url}</span>. To change the address or the key, connect it again
        under the same name.
      </p>
      <RemoveButton
        what={columnLabel(name)}
        busy={forget.isPending}
        onRemove={() => forget.mutate({ kind: "connection", id })}
      />
    </Fold>
  );
}

/** Which tools of a service may run without a question. Asked for when the row is opened. */
function ServiceTools({
  id,
  trusted,
  onChange,
}: {
  id: string;
  trusted: string[];
  onChange: (trusted: string[]) => void;
}) {
  const trpc = useTRPC();
  const { data, isPending, error, refetch } = useQuery(
    trpc.connectionTools.queryOptions({ id }, { retry: false, staleTime: 60_000 }),
  );
  if (isPending) return <p className="text-soft">Asking the service what it can do</p>;
  if (error)
    return (
      <p className="font-medium text-pretty text-ember">
        {error.message}{" "}
        <button type="button" className="link" onClick={() => refetch()}>
          Try again
        </button>
      </p>
    );
  if (!data.length) return <p className="text-soft">This service offers no tools.</p>;
  return (
    <>
      <p className="max-w-[62ch] text-pretty text-soft">
        It asks before it uses a tool of a service. Turn that off for the ones that only look
        something up.
      </p>
      <ul className="mt-2">
        {data.map((tool) => (
          <li key={tool.name} className="flex items-start gap-4 border-t py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block font-semibold break-words">{columnLabel(tool.name)}</span>
              {tool.description && (
                <span className="line-clamp-3 text-pretty text-soft">{tool.description}</span>
              )}
            </span>
            <label className="flex shrink-0 cursor-pointer items-center gap-2 pt-px text-soft">
              <input
                type="checkbox"
                className="size-4 accent-go"
                checked={trusted.includes(tool.name)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...trusted, tool.name]
                      : trusted.filter((other) => other !== tool.name),
                  )
                }
              />
              Without asking
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}

function Connect({ known, names }: { known: Tools; names: string[] }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const connect = useMutation({
    mutationFn: () =>
      known.client.saveConnection.mutate({
        name: name.trim(),
        url: url.trim(),
        ...(secret.trim() && { secret: secret.trim() }),
      }),
    onSuccess: ({ tools }) => {
      toast(`Connected. It offers ${plural(tools.length, "tool")}.`);
      setOpen(false);
      setName("");
      setUrl("");
    },
    // A key is not kept on the page, whether it worked or not.
    onSettled: () => {
      setSecret("");
      known.refresh();
    },
  });
  if (!open)
    return (
      <button type="button" className="btn btn-line mt-4" onClick={() => setOpen(true)}>
        Connect a service
      </button>
    );
  const taken = names.includes(
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_"),
  );
  const ready = name.trim() && URL.canParse(url.trim()) && !connect.isPending;
  return (
    <form
      className="mt-5 grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) connect.mutate();
      }}
    >
      <label className="grid gap-1 font-semibold">
        Name
        <input
          // biome-ignore lint/a11y/noAutofocus: the form opens because someone asked for it
          autoFocus
          className="input font-normal"
          maxLength={40}
          placeholder="Calendar"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        {taken && (
          <span className="text-sm font-normal text-soft">
            This takes the place of the one you have with that name.
          </span>
        )}
      </label>
      <label className="grid gap-1 font-semibold">
        Address
        <input
          type="url"
          className="input font-normal"
          maxLength={500}
          placeholder="https://example.com/mcp"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <label className="grid gap-1 font-semibold">
        Key, if it needs one
        <input
          type="password"
          autoComplete="off"
          className="input font-normal"
          maxLength={4000}
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
        />
        <span className="text-sm font-normal text-soft">
          Stored encrypted on this server. The agent never sees it.
        </span>
      </label>
      {connect.isError && (
        <p role="alert" className="font-medium text-pretty text-ember">
          {connect.error.message}
        </p>
      )}
      <div className="flex gap-1">
        <button type="submit" className="btn btn-go" disabled={!ready}>
          {connect.isPending ? "Trying it" : "Connect"}
        </button>
        <button type="button" className="btn btn-text" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
