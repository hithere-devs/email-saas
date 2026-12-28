import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Logo } from "@/components/logo";
import { OpenSample } from "@/components/open-sample";
import { SignInForm } from "@/components/sign-in-form";
import { useTRPC } from "@/lib/trpc";
import { usePageTitle } from "@/lib/use-page-title";

export function SignIn() {
  usePageTitle("Sign in");
  const trpc = useTRPC();
  const { data } = useQuery(trpc.welcome.queryOptions());
  return (
    <main className="grid min-h-dvh max-lg:grid-rows-[auto_1fr] lg:grid-cols-2">
      <div className="flex flex-col px-5 sm:px-8 lg:px-[5vw]">
        <Link to="/" className="flex h-20 items-center self-start rounded-md">
          <Logo />
        </Link>
        <div className="my-auto pt-2 pb-8 lg:pb-20">
          <h1 className="flare max-w-[8em] text-[clamp(2.5rem,5vw,4.75rem)] leading-[0.98]">
            Open your mail
          </h1>
          {data?.sampleMailbox && (
            <div className="mt-6 max-w-[26rem] text-lg text-soft">
              <p>Only looking? Try it with made-up mail. You don't need an account.</p>
              <div className="mt-4 text-ink">
                <OpenSample className="btn btn-line h-11 px-5">Try the sample inbox</OpenSample>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="field grid px-5 py-10 sm:px-8 lg:items-center lg:px-[5vw]">
        <div className="w-full max-w-[25rem]">
          <SignInForm />
        </div>
      </div>
    </main>
  );
}
