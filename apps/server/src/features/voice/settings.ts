import { z } from "zod";

export const voiceSettings = z.object({
  /** A language code like en-IN. "auto" goes by the browser. */
  language: z
    .string()
    .regex(/^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,8})*)$/)
    .default("auto"),
  /** Who turns speech into text: the browser, or the speech model of this server. */
  with: z.enum(["browser", "server"]).default("browser"),
  /** Whether answers of the agent are read out. */
  speak: z.enum(["never", "spoken", "always"]).default("spoken"),
  speed: z.number().min(0.6).max(2).default(1),
  /** A task that was spoken starts right away, and does not wait for a press. */
  startAtOnce: z.boolean().default(false),
});
