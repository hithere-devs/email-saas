import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { go } from "./routes";
import { newsLine } from "./sent";
import { useTRPC, useTRPCClient } from "./trpc";
import { usePreferences } from "./use-preferences";

const EVERY = 30_000;

/** Says so when someone opens or clicks, once, and in one line however many there were. */
export function useSentNews() {
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const { tellOpens } = usePreferences();
  const sent = trpc.sent.pathKey();
  const counts = trpc.sentCounts.pathKey();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keys never change
  useEffect(() => {
    if (!tellOpens) return;
    let since: number | null = null;
    let stopped = false;
    const look = async () => {
      const found = await client.sentNews.query({ since }).catch(() => null);
      if (!found || stopped) return;
      since = found.last;
      const line = newsLine(found.news);
      if (!line) return;
      queryClient.invalidateQueries({ queryKey: sent });
      queryClient.invalidateQueries({ queryKey: counts });
      const emails = new Set(found.news.map((n) => n.threadId));
      const [only] = emails;
      toast(line, {
        id: "sent-news",
        duration: 8000,
        action: {
          label: "Show",
          onClick: () => go("sent", emails.size === 1 ? only : null),
        },
      });
    };
    look();
    const timer = setInterval(look, EVERY);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [client, tellOpens, queryClient]);
}
