import { z } from "zod";
import { agentTool, type Toolbox } from "../../agent/tool";
import { localTime } from "../../ai/clock";
import { quote } from "../../ai/prompt";
import { listNewSenders } from "../../mail/senders";

export const screenerTools: Toolbox = {
  list_new_senders: agentTool({
    description:
      "People who wrote for the first time and wait to be let in, with their latest email. Let them in or keep them out with decide_sender.",
    input: z.object({}),
    label: () => "Looking at new senders",
    repeatable: true,
    run: async (c) =>
      (await listNewSenders(c.db, c.userId, c.task.mailboxId ?? undefined))
        .map(
          (s) =>
            `<email from="${quote(s.name)} (${s.address})" mails="${s.mails}" last="${localTime(s.lastMessageAt, c.me.timeZone)}" subject="${quote(s.subject)}">${quote(s.snippet)}</email>`,
        )
        .join("\n") || "Nobody waits.",
  }),
};
