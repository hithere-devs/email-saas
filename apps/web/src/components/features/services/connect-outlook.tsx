import { MicrosoftOutlookLogo } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";

const BACK = "/connect?service=outlook";

/** Sends the person to Microsoft. They come back to /connect, which adds the mailbox. */
export function ConnectOutlook({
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
      // Always linked to the account that is signed in, never a way to make a new one.
      const { error } = await authClient.linkSocial({
        provider: "microsoft",
        callbackURL: BACK,
        errorCallbackURL: BACK,
        ...(again && { loginHint: again }),
      });
      if (error) throw new Error(error.message);
      // Keep the button busy until Microsoft opens.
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
        <MicrosoftOutlookLogo size={18} weight="bold" aria-hidden="true" />
        {connect.isPending ? "Opening Microsoft" : children}
      </button>
      {connect.isError && (
        <span role="alert" className="font-medium text-ember">
          Microsoft did not open. Try again in a moment.
        </span>
      )}
    </span>
  );
}

/** Puts the reasons Microsoft and the sign-in library give into words. */
export function microsoftProblem(code: string | null) {
  if (!code) return null;
  if (code === "access_denied" || code === "consent_required")
    return "Nothing was connected. If your company manages this account, its administrator may have to allow this app first.";
  if (/already_linked|different_user/.test(code))
    return "That Outlook address is connected to another account here.";
  return "Microsoft could not connect your mailbox. Try again in a moment.";
}
