import type { AppRouter } from "@hithere/server/router";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";

export const { TRPCProvider, useTRPC, useTRPCClient } = createTRPCContext<AppRouter>();

type Outputs = inferRouterOutputs<AppRouter>;
export type ThreadRow = Outputs["threads"]["threads"][number];
export type ThreadPage = Outputs["threads"];
export type FullThread = Outputs["thread"];
export type FullMessage = FullThread["messages"][number];
export type Outgoing = Outputs["outgoing"][number];
export type SearchResult = Outputs["search"][number];
export type Person = ThreadRow["people"][number];
