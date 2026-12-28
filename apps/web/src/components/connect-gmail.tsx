import { GoogleLogo } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";

/** Sends the person to Google. They come back to /connect, which adds the mailbox. */
export function ConnectGmail({
  children,
  className = "btn btn-go",
  again,
}: {
  children: React.ReactNode;
  className?: string;
  /** The address of a mailbox that is already here, to renew its access. */
  again?: string;
}) {
  const connect = useMutation({
    mutationFn: async () => {
      const { data } = await authClient.getSession();
      const guest = data && "isAnonymous" in data.user && data.user.isAnonymous;
      const options = {
        provider: "google",
        callbackURL: "/connect",
        errorCallbackURL: data && !guest ? "/connect" : "/sign-in",
        // Google then offers this address first, so the right one is renewed.
        ...(again && { loginHint: again }),
      } as const;
      // Guests and visitors get an account of their own. Everyone else keeps the one they have,
      // also when they pick another address at Google than the one that has to be renewed.
      const { error } =
        data && !guest
          ? await authClient.linkSocial(options)
          : await authClient.signIn.social(options);
      if (error) throw new Error(error.message);
      // Keep the button busy until Google opens.
      await new Promise(() => {});
    },
  });
  return (
    <span className="inline-flex flex-col gap-2">
      <button
        type="button"
        className={className}
        disabled={connect.isPending}
        onClick={() => connect.mutate()}
      >
        <GoogleLogo size={18} weight="bold" aria-hidden="true" />
        {connect.isPending ? "Opening Google" : children}
      </button>
      {connect.isError && (
        <span role="alert" className="font-medium text-ember">
          Google did not open. Try again in a moment.
        </span>
      )}
    </span>
  );
}

/** Puts the reasons Google and the sign-in library give into words. */
export function googleProblem(code: string | null) {
  if (!code) return null;
  if (/sign_ups_closed|unable_to_create_user/i.test(code))
    return "This server is private, and that Google account is not connected to it.";
  if (code === "access_denied") return "You stopped at Google, so nothing was connected.";
  if (/not_linked|unable_to_link/.test(code))
    return "There is already an account here with that address. Sign in with its password, then connect Gmail in Settings.";
  if (/already_linked/.test(code))
    return "That Gmail address is connected to another account here.";
  return "Google could not sign you in. Try again in a moment.";
}
