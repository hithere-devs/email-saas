import type { AppRouter } from "@hithere/server/router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import { useState } from "react";
import { Toaster } from "sonner";
import superjson from "superjson";
import { TRPCProvider } from "@/lib/trpc";

const makeQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        // Missing or forbidden things will not appear on a second try.
        retry: (count, error) => {
          const status = error instanceof TRPCClientError ? error.data?.httpStatus : undefined;
          return count < 2 && !(status && status < 500);
        },
      },
    },
  });

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(makeQueryClient);
  const [trpcClient] = useState(() =>
    createTRPCClient<AppRouter>({
      links: [httpBatchLink({ url: "/api/trpc", transformer: superjson })],
    }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {children}
        <Toaster
          position="bottom-left"
          offset={20}
          toastOptions={{
            unstyled: true,
            classNames: {
              toast:
                "flex w-full items-center gap-3 rounded-lg bg-ink px-4 py-3 text-sm text-sheet shadow-lift",
              title: "font-medium",
              actionButton:
                "ml-auto shrink-0 rounded-sm px-2 py-1 font-semibold underline underline-offset-4",
              description: "opacity-80",
            },
          }}
        />
      </TRPCProvider>
    </QueryClientProvider>
  );
}
