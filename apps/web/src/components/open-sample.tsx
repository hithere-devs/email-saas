import { useMutation } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";
import { useTRPCClient } from "@/lib/trpc";

/** Opens a private sample mailbox, making a throwaway account if nobody is signed in. */
export function OpenSample({
  children,
  className = "button button-ink",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const client = useTRPCClient();
  const open = useMutation({
    mutationFn: async () => {
      const { data } = await authClient.getSession();
      if (!data) {
        const { error } = await authClient.signIn.anonymous();
        if (error) throw new Error(error.message);
      }
      await client.addSampleMailbox.mutate();
      window.location.assign("/mail");
      // Keep the button busy until the new page loads.
      await new Promise(() => {});
    },
  });
  return (
    <span className="inline-flex flex-col gap-2">
      <button
        type="button"
        className={className}
        disabled={open.isPending}
        onClick={() => open.mutate()}
      >
        {open.isPending ? "Opening the sample inbox" : children}
      </button>
      {open.isError && (
        <span role="alert" className="text-sm text-stamp">
          The sample inbox did not open. Try again in a moment.
        </span>
      )}
    </span>
  );
}
