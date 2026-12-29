import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { appWays } from "@/components/features/apps/settings";
import { Ways } from "@/components/features/fields";
import { Logo } from "@/components/logo";
import { useTRPC } from "@/lib/trpc";
import { useFeature } from "@/lib/use-features";
import { usePageTitle } from "@/lib/use-page-title";

type May = (typeof appWays)[number][0];
const scopes: Record<May, string[]> = {
  read: ["mail:read"],
  draft: ["mail:read", "mail:draft"],
  file: ["mail:read", "mail:draft", "mail:file"],
};

/** Another app asks to use this mail. Nothing happens before the person says so here. */
export function Allow() {
  usePageTitle("Allow an app");
  const trpc = useTRPC();
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const clientId = params.get("client_id") ?? "";
  const redirect = params.get("redirect_uri") ?? "";
  const asked = (params.get("scope") ?? "").split(" ");
  const { data: app } = useQuery(trpc.apps.asking.queryOptions({ clientId }));
  const { feature, turn } = useFeature("apps");
  const [picked, setPicked] = useState<May | null>(null);
  const may = picked ?? feature?.settings.may ?? "draft";
  // Only what the app asked for can be given.
  const ways = appWays.filter(([way]) => scopes[way].every((scope) => asked.includes(scope)));
  const given = ways.some(([way]) => way === may) ? may : (ways.at(-1)?.[0] ?? "read");
  const answer = useMutation({
    mutationFn: async (accept: boolean) => {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accept,
          ...(accept && {
            scope: asked
              .filter((scope) => !scope.startsWith("mail:") || scopes[given].includes(scope))
              .join(" "),
          }),
          oauth_query: window.location.search.slice(1),
        }),
      });
      const said = (await response.json().catch(() => ({}))) as {
        url?: string;
        redirect_uri?: string;
        message?: string;
      };
      const to = said.url ?? said.redirect_uri;
      if (!response.ok || !to)
        throw new Error("That took too long, so the app has to ask again. Go back and start over.");
      window.location.assign(to);
      // Keep the button busy until the other page opens.
      await new Promise(() => {});
    },
  });
  const name = app?.name || app?.host || "An app";
  const host = URL.canParse(redirect) ? new URL(redirect).host : redirect;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host);
  return (
    <main className="field grid min-h-dvh content-start justify-items-start gap-6 px-5 py-6 pb-16 sm:px-8 lg:px-[5vw]">
      <Logo />
      <h1 className="flare mt-[6vh] max-w-[14em] text-[clamp(2.25rem,4.5vw,4rem)] leading-[1.02]">
        {name} wants to use your mail
      </h1>
      <p className="max-w-[40rem] text-lg text-pretty">
        After your yes you go back to <span className="font-semibold">{host}</span>.{" "}
        {local
          ? "That is a program on this computer. Only say yes if you just started this yourself."
          : "Only say yes if you just started this there yourself."}
      </p>
      <div className="w-full max-w-[40rem]">
        <h2 className="mb-2 text-lg font-semibold">What it may do</h2>
        <Ways label="What it may do" ways={ways} value={given} onChange={setPicked} />
        <p className="mt-3 text-soft">
          It can never send or delete. You can disconnect it in Settings at any time.
        </p>
      </div>
      {feature && !feature.on && (
        <div className="max-w-[40rem]">
          <p className="mb-3 font-medium text-pretty">
            Connected apps are turned off for you, so it could not do anything yet.
          </p>
          <button type="button" className="btn btn-line h-11 px-5" onClick={() => turn(true)}>
            Turn them on
          </button>
        </div>
      )}
      {answer.isError && (
        <p role="alert" className="max-w-[40rem] font-medium text-pretty text-ember">
          {answer.error.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-go h-12 px-6 text-lg"
          disabled={answer.isPending || !feature?.on || !ways.length}
          onClick={() => answer.mutate(true)}
        >
          Allow {name}
        </button>
        <button
          type="button"
          className="btn btn-line h-12 px-6 text-lg"
          disabled={answer.isPending}
          onClick={() => answer.mutate(false)}
        >
          Don't allow it
        </button>
      </div>
    </main>
  );
}
