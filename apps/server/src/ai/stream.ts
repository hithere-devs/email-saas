export type StreamEvent =
  | { type: "sources"; sources: unknown[] }
  | { type: "text"; text: string }
  | { type: "error"; message: string };

type Part = { type: string; text?: string; error?: unknown };

/** Sends events as one JSON object per line. Model failures reach the reader as an error event. */
export function streamEvents(first: StreamEvent[], parts: AsyncIterable<Part>) {
  const encoder = new TextEncoder();
  const line = (event: StreamEvent) => encoder.encode(`${JSON.stringify(event)}\n`);
  const failed: StreamEvent = {
    type: "error",
    message: "The AI model did not answer. Check that it is running, then try again.",
  };
  const body = new ReadableStream({
    async start(controller) {
      for (const event of first) controller.enqueue(line(event));
      let wrote = false;
      try {
        for await (const part of parts) {
          if (part.type === "text-delta" && part.text) {
            wrote = true;
            controller.enqueue(line({ type: "text", text: part.text }));
          } else if (part.type === "error") throw part.error;
        }
        if (!wrote) controller.enqueue(line(failed));
      } catch (error) {
        console.error("AI request failed:", error);
        controller.enqueue(line(failed));
      }
      controller.close();
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
  });
}
