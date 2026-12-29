import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useTRPC } from "./trpc";
import { useFeature } from "./use-features";

/* Talking instead of typing: speech into text, and answers read out. */

type Result = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<Result> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
const recognition = () => {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
export const browserListens = () => Boolean(recognition());

/** Joins what was said to what is there, with one space and nothing doubled. */
export const joinSpoken = (before: string, said: string) =>
  [before.trimEnd(), said.trim()].filter(Boolean).join(before.endsWith("\n") ? "\n" : " ");

const problems: Record<string, string> = {
  "not-allowed": "The browser doesn't allow the microphone here. Allow it in the address bar.",
  "service-not-allowed": "This browser has no speech service. Use Chrome, Edge or Safari.",
  "audio-capture": "No microphone was found.",
  network: "The speech service did not answer. Check your connection.",
};

/** Listens until it is told to stop, or until nothing more is said. */
export function useDictation(onText: (text: string, done: boolean) => void) {
  const trpc = useTRPC();
  const { feature } = useFeature("voice");
  const { data: server } = useQuery(
    trpc.server.queryOptions(undefined, { staleTime: Number.POSITIVE_INFINITY }),
  );
  const [state, setState] = useState<"off" | "listening" | "writing">("off");
  const end = useRef<(() => void) | null>(null);
  const heard = useRef(onText);
  heard.current = onText;
  const settings = feature?.settings;
  const byServer = Boolean(server?.speech && (settings?.with === "server" || !browserListens()));
  const possible = Boolean(feature?.on && (byServer || browserListens()));
  const language =
    !settings || settings.language === "auto" ? navigator.language : settings.language;

  // Leaving the page also ends listening.
  useEffect(() => () => end.current?.(), []);

  const listen = useCallback(() => {
    const Recognizer = recognition();
    if (!Recognizer) return;
    const line = new Recognizer();
    line.lang = language;
    line.continuous = true;
    line.interimResults = true;
    let finished = "";
    line.onresult = ({ results }) => {
      let sure = "";
      let maybe = "";
      for (const result of Array.from(results)) {
        if (result.isFinal) sure = joinSpoken(sure, result[0].transcript);
        else maybe = joinSpoken(maybe, result[0].transcript);
      }
      finished = sure;
      heard.current(joinSpoken(sure, maybe), false);
    };
    line.onerror = ({ error }) => {
      if (error !== "no-speech" && error !== "aborted")
        toast(problems[error] ?? "That was not understood. Try again.");
    };
    line.onend = () => {
      end.current = null;
      setState("off");
      heard.current(finished, true);
    };
    end.current = () => line.stop();
    line.start();
    setState("listening");
  }, [language]);

  const record = useCallback(async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return void toast(problems["not-allowed"] as string);
    }
    const recorder = new MediaRecorder(stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = ({ data }) => parts.push(data);
    recorder.onstop = async () => {
      for (const track of stream.getTracks()) track.stop();
      end.current = null;
      setState("writing");
      const form = new FormData();
      form.set("sound", new Blob(parts, { type: recorder.mimeType }), "speech");
      form.set("language", language);
      try {
        const response = await fetch("/api/speech", { method: "POST", body: form });
        if (!response.ok) throw new Error(await response.text());
        heard.current(((await response.json()) as { text: string }).text, true);
      } catch (error) {
        toast((error as Error).message || "That was not understood. Try again.");
        heard.current("", true);
      }
      setState("off");
    };
    end.current = () => recorder.state !== "inactive" && recorder.stop();
    recorder.start();
    setState("listening");
    // Long enough for a letter, and it never listens for hours by mistake.
    setTimeout(() => recorder.state === "recording" && recorder.stop(), 180_000);
  }, [language]);

  const toggle = () => {
    if (end.current) return end.current();
    if (state !== "off") return;
    stopSpeaking();
    if (byServer) record();
    else listen();
  };
  return { possible, state, toggle, settings };
}

/* Reading out. */

/** Tasks that were spoken get a spoken answer. */
const spoken = new Set<string>();
export const wasSpoken = (task: string) => spoken.has(task);
export const noteSpoken = (task: string) => void spoken.add(task);

export const canSpeak = () => "speechSynthesis" in window;
export const stopSpeaking = () => canSpeak() && window.speechSynthesis.cancel();

/** Without links, marks and IDs, which nobody wants to hear. */
export const speakable = (text: string) =>
  text
    .replace(/\[(mail|file):[\w-]+\]/g, "")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/[*_#`>]+/g, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/[ \t]+/g, " ")
    .trim();

export function speak(text: string, { language, speed }: { language: string; speed: number }) {
  if (!canSpeak()) return;
  stopSpeaking();
  // Some browsers stop in the middle of a long text, so it goes sentence by sentence.
  for (const part of speakable(text).match(/[^.!?\n।]+[.!?।]*/g) ?? []) {
    if (!part.trim()) continue;
    const words = new SpeechSynthesisUtterance(part.trim());
    if (language !== "auto") words.lang = language;
    words.rate = speed;
    window.speechSynthesis.speak(words);
  }
}
