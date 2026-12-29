import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { plural } from "@/lib/format";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { MoreChoices, Options, Setting, Stepper, SwitchSetting } from "../../mail/controls";
import { Group, MailboxesField } from "../fields";
import { useDecide } from "./decide";

const places = [
  ["trash", "Trash"],
  ["spam", "Spam"],
  ["done", "Done"],
] as const;

export function ScreenerSettings() {
  const { feature, set } = useFeature("screener");
  if (!feature) return null;
  const s = feature.settings;
  return (
    <>
      <Group title="Who has to wait">
        <SwitchSetting
          title="Newsletters and offers"
          text="Also the ones from places you never heard of."
          on={s.newsletters}
          onChange={(newsletters) => set({ newsletters })}
        />
        <SwitchSetting
          title="Receipts, codes and notices"
          text="Off lets them through. Holding these back can cost you a sign-in code."
          on={s.notices}
          onChange={(notices) => set({ notices })}
        />
        <SwitchSetting
          title="Colleagues come in by themselves"
          text="Everyone whose address ends like yours. Not used for Gmail and other places where anyone can have an address."
          on={s.colleagues}
          onChange={(colleagues) => set({ colleagues })}
        />
        <SwitchSetting
          title="Say on Today that someone waits"
          text="Off, you find them in the folders."
          on={s.onToday}
          onChange={(onToday) => set({ onToday })}
        />
      </Group>
      <Blocked />
      <MoreChoices>
        <Setting title="Mail of someone you said no to" text="From then on, and what waits now.">
          <Options
            label="Mail of someone you said no to"
            options={places}
            value={s.to}
            onChange={(to) => set({ to })}
          />
        </Setting>
        <Setting
          title="When you never decide"
          text="What waits this long is marked done. 0 keeps it waiting."
        >
          <Stepper
            label="When you never decide"
            value={s.tidyAfter}
            min={0}
            max={90}
            unit={["day", "days"]}
            onChange={(tidyAfter) => set({ tidyAfter })}
          />
        </Setting>
        <Setting title="In which mailboxes new people wait" below>
          <MailboxesField
            label="In which mailboxes new people wait"
            value={s.mailboxIds}
            onChange={(mailboxIds) => set({ mailboxIds })}
          />
        </Setting>
      </MoreChoices>
    </>
  );
}

/** Works with the feature off as well, because blocking someone needs no feature. */
function Blocked() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data = [] } = useQuery(trpc.screener.choices.queryOptions());
  const decide = useDecide();
  const forget = useMutation(
    trpc.screener.forget.mutationOptions({
      onError: (error) => void toast(error.message),
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.screener.pathKey() }),
    }),
  );
  const [text, setText] = useState("");
  const who = text.trim().toLowerCase();
  const entry = who.includes("@") ? who : `@${who}`;
  const fits = /^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(entry);
  const blocked = data.filter((c) => !c.allowed);
  const allowed = data.filter((c) => c.allowed);
  const list = (rows: typeof data, words: string) => (
    <ul className="border-t">
      {rows.map((c) => (
        <li key={c.id} className="flex items-center gap-3 border-b py-2.5">
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium">
              {c.who.startsWith("@") ? `Everyone at ${c.who.slice(1)}` : c.name || c.who}
            </span>
            <span className="text-soft">
              {c.name && !c.who.startsWith("@") && ` ${c.who}`}
              {c.uses > 0 && `, kept out ${plural(c.uses, "time")}`}
            </span>
          </span>
          <button
            type="button"
            className="btn btn-text"
            disabled={forget.isPending}
            onClick={() => forget.mutate({ id: c.id })}
          >
            {words}
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <Group
      title="Blocked senders"
      text="Their mail never reaches you. This works with the switch above off, too."
    >
      <form
        className="mb-4 flex max-w-[28rem] gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (fits)
            decide.mutate(
              { who: [entry], allow: false, old: true },
              { onSuccess: () => setText("") },
            );
        }}
      >
        <input
          aria-label="Someone to block"
          placeholder="maya@example.com or example.com"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="input min-w-0 flex-1 pointer-coarse:min-h-11"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="btn btn-line h-10!" disabled={!fits || decide.isPending}>
          Block
        </button>
      </form>
      {blocked.length > 0 ? list(blocked, "Unblock") : <p className="text-soft">Nobody yet.</p>}
      {allowed.length > 0 && (
        <details className="mt-6">
          <summary className="link w-fit list-none">
            {plural(allowed.length, "person", "people")} you let in
          </summary>
          <div className="mt-3">{list(allowed, "Forget")}</div>
        </details>
      )}
    </Group>
  );
}
