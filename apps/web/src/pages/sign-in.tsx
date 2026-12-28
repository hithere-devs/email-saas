import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { OpenSample } from "@/components/open-sample";
import { Logo } from "@/components/postmark";
import { SignInForm } from "@/components/sign-in-form";
import { useTRPC } from "@/lib/trpc";
import { usePageTitle } from "@/lib/use-page-title";

export function SignIn() {
  usePageTitle("Sign in");
  const trpc = useTRPC();
  const { data } = useQuery(trpc.welcome.queryOptions());
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-sm content-center gap-8 px-5 py-12">
      <Link to="/" className="flex items-center gap-2.5 font-semibold">
        <Logo className="h-6 text-stamp" />
        Hithere Mail
      </Link>
      <div className="rounded-lg bg-sheet p-6">
        <h1 className="wide mb-6 text-2xl font-bold">Open your mail</h1>
        <SignInForm />
      </div>
      {data?.sampleMailbox && (
        <div className="grid gap-3 text-sm text-faded">
          <p>Just looking? Try it with made-up mail. No account needed.</p>
          <OpenSample className="button button-line">Open a sample inbox</OpenSample>
        </div>
      )}
    </main>
  );
}
