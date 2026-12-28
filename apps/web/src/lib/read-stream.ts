type StreamEvent<S> =
  | { type: "sources"; sources: S[] }
  | { type: "text"; text: string }
  | { type: "error"; message: string };

/** Reads one JSON event per line from an AI endpoint. */
export async function readStream<S = never>(
  url: string,
  body: unknown,
  onEvent: (event: StreamEvent<S>) => void,
  signal?: AbortSignal,
) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) throw new Error((await response.text()) || "No answer.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    const lines = (rest + (value ?? "")).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line) onEvent(JSON.parse(line));
    if (done) return;
  }
}
