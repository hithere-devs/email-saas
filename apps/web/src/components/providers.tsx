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
          mobileOffset={{ bottom: "calc(5rem + env(safe-area-inset-bottom))", left: 12, right: 12 }}
          style={{ "--width": "28rem" } as React.CSSProperties}
          toastOptions={{
            unstyled: true,
            classNames: {
              toast:
                "flex w-full items-center gap-3 rounded-lg bg-ink py-2 pr-2 pl-4 text-base text-page shadow-lift",
              title: "font-medium",
              content: "min-w-0 py-1",
              actionButton:
                "ml-auto h-8 shrink-0 rounded-md bg-page/15 px-3 font-semibold hover:bg-page/25",
            },
          }}
        />
      </TRPCProvider>
    </QueryClientProvider>
  );
}
