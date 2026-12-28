/** Reads one JSON event per line from an AI endpoint. */
export async function readStream<Event>(
  url: string,
  body: unknown,
  onEvent: (event: Event) => void,
  signal?: AbortSignal,
) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body)
    throw new Error((await response.text()) || "The server did not answer. Try again.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    const lines = (rest + (value ?? "")).split("\n");
    rest = lines.pop() ?? "";
    if (done && rest) lines.push(rest);
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as Event);
    if (done) return;
  }
}
