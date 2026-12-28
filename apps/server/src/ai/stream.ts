import { forPerson } from "./priority";

type Failure = { type: "error"; message: string };

const failed: Failure = {
  type: "error",
  message: "The AI model did not answer. Check that it is running, then try again.",
};

/** Sends events as one JSON object per line. Failures reach the reader as an error event. */
export function streamEvents<E extends { type: string }>(
  run: (emit: (event: E | Failure) => void) => Promise<void>,
) {
  const encoder = new TextEncoder();
  let open = true;
  const body = new ReadableStream({
    async start(controller) {
      let sent = 0;
      const emit = (event: E | Failure) => {
        if (!open) return;
        if (event.type === "text" || event.type === "proposal") sent++;
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      try {
        await forPerson(() => run(emit));
        if (!sent) emit(failed);
      } catch (error) {
        if (open) console.error("AI request failed:", error);
        emit(failed);
      }
      if (open) controller.close();
      open = false;
    },
    cancel() {
      open = false;
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
  });
}
