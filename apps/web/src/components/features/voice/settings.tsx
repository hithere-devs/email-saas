import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { browserListens, canSpeak, speak } from "@/lib/voice";
import { MoreChoices, Options, Setting, SwitchSetting } from "../../mail/controls";
import { Mic } from "../../mail/mic";

const languages = [
  ["auto", "Same as my browser"],
  ["en-IN", "English, India"],
  ["en-GB", "English, UK"],
  ["en-US", "English, US"],
  ["hi-IN", "Hindi"],
  ["bn-IN", "Bengali"],
  ["ta-IN", "Tamil"],
  ["te-IN", "Telugu"],
  ["mr-IN", "Marathi"],
  ["gu-IN", "Gujarati"],
  ["kn-IN", "Kannada"],
  ["ml-IN", "Malayalam"],
  ["pa-IN", "Punjabi"],
  ["ur-IN", "Urdu"],
  ["de-DE", "German"],
  ["fr-FR", "French"],
  ["es-ES", "Spanish"],
  ["pt-BR", "Portuguese"],
  ["ar-SA", "Arabic"],
  ["ja-JP", "Japanese"],
  ["zh-CN", "Chinese"],
] as const;

export function VoiceSettings() {
  const trpc = useTRPC();
  const { feature, set } = useFeature("voice");
  const { data: server } = useQuery(trpc.server.queryOptions());
  const [test, setTest] = useState("");
  if (!feature) return null;
  const s = feature.settings;
  return (
    <>
      <Setting title="Language you speak" text="Also the one answers are read out in.">
        <select
          aria-label="Language you speak"
          className="input w-auto! pointer-coarse:min-h-11"
          value={s.language}
          onChange={(event) => set({ language: event.target.value })}
        >
          {languages.map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </Setting>
      <Setting title="Read answers of the agent out loud" below>
        <Options
          label="Read answers of the agent out loud"
          options={
            [
              ["spoken", "When I asked by voice"],
              ["always", "Always"],
              ["never", "Never"],
            ] as const
          }
          value={s.speak}
          onChange={(value) => set({ speak: value })}
        />
      </Setting>
      <SwitchSetting
        title="Start spoken tasks right away"
        text="When you stop talking, the agent begins. Off gives you a moment to read what it heard."
        on={s.startAtOnce}
        onChange={(startAtOnce) => set({ startAtOnce })}
      />
      {feature.on && (
        <Setting
          title="Try it"
          text="Press the microphone, say something, and press it again."
          below
        >
          <span className="flex max-w-[30rem] items-center gap-1 rounded-md border border-soft pr-1 pl-3">
            <input
              aria-label="What it heard"
              className="h-10 min-w-0 flex-1 bg-transparent text-lg outline-none"
              placeholder="What it heard shows up here"
              value={test}
              onChange={(event) => setTest(event.target.value)}
            />
            <Mic value={test} onChange={setTest} />
          </span>
          {canSpeak() && (
            <button
              type="button"
              className="link mt-2.5"
              onClick={() => speak(test || "This is how answers sound.", s)}
            >
              Read it out
            </button>
          )}
        </Setting>
      )}
      <MoreChoices>
        <Setting title="Speed of the voice">
          <Options
            label="Speed of the voice"
            options={
              [
                [0.8, "Slow"],
                [1, "Normal"],
                [1.25, "Fast"],
                [1.6, "Very fast"],
              ] as const
            }
            value={s.speed as 1}
            onChange={(speed) => set({ speed })}
          />
        </Setting>
        <Setting
          title="Who turns speech into text"
          text={
            server?.speech
              ? "The browser sends it to its maker, such as Google or Apple. This server uses its own speech model and keeps no recordings."
              : `The browser sends it to its maker, such as Google or Apple. Whoever runs this server can add a speech model with SPEECH_BASE_URL in its .env file.${browserListens() ? "" : " This browser can't do it, so use Chrome, Edge or Safari."}`
          }
          below
        >
          <Options
            label="Who turns speech into text"
            options={
              [
                ["browser", "This browser"],
                ...(server?.speech ? ([["server", "This server"]] as const) : []),
              ] as readonly (readonly ["browser" | "server", string])[]
            }
            value={server?.speech ? s.with : "browser"}
            onChange={(value) => set({ with: value })}
          />
        </Setting>
      </MoreChoices>
    </>
  );
}
