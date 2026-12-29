import { env } from "../../env";

export class SpeechProblem extends Error {}

/** Sends a recording to the speech model of this server and gives back what was said. */
export async function listen(sound: File, language: string, request: typeof fetch = fetch) {
  const { SPEECH_BASE_URL, SPEECH_MODEL, SPEECH_API_KEY } = env();
  if (!SPEECH_BASE_URL || !SPEECH_MODEL)
    throw new SpeechProblem("No speech model is set up on this server.");
  const form = new FormData();
  // The ending tells the service what kind of recording it is.
  const kind = sound.type.split(";")[0]?.split("/")[1] ?? "webm";
  form.set("file", sound, `speech.${kind === "mpeg" ? "mp3" : kind === "x-m4a" ? "m4a" : kind}`);
  form.set("model", SPEECH_MODEL);
  const short = language.split("-")[0] ?? "";
  if (/^[a-z]{2}$/.test(short)) form.set("language", short);
  let response: Response;
  try {
    response = await request(`${SPEECH_BASE_URL.replace(/\/$/, "")}/audio/transcriptions`, {
      method: "POST",
      headers: SPEECH_API_KEY ? { Authorization: `Bearer ${SPEECH_API_KEY}` } : {},
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    console.error("The speech model did not answer:", error);
    throw new SpeechProblem("The speech model did not answer. Try again in a moment.");
  }
  if (!response.ok) {
    console.error("The speech model refused a recording:", response.status);
    throw new SpeechProblem("The speech model could not use that recording.");
  }
  const { text = "" } = (await response.json()) as { text?: string };
  return text.trim();
}
