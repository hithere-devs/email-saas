import type { AppRouter } from "@hithere/server/router";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";

export const { TRPCProvider, useTRPC, useTRPCClient } = createTRPCContext<AppRouter>();

type Outputs = inferRouterOutputs<AppRouter>;
type Inputs = inferRouterInputs<AppRouter>;
export type ThreadRow = Outputs["threads"]["threads"][number];
export type ThreadPage = Outputs["threads"];
export type FullThread = Outputs["thread"];
export type FullMessage = FullThread["messages"][number];
export type Outgoing = Outputs["outgoing"][number];
export type SentMail = Outputs["sent"]["mails"][number];
export type SearchResult = Outputs["search"][number];
export type Person = ThreadRow["people"][number];
export type Choice = FullThread["choices"][number];
export type TodayCard = Outputs["today"]["decisions"][number];
export type Autopilot = Outputs["autopilot"];
export type RulePreview = Outputs["previewRule"];
export type RuleAction = Inputs["saveRule"]["action"];
export type Lane = ThreadRow["lane"];
export type Mailbox = Outputs["mailboxes"][number];
export type MailboxColor = Mailbox["color"];
export type Preferences = Outputs["preferences"];
export type Notice = Outputs["today"]["notices"][number];
export type AutopilotRule = Autopilot["rules"][number];
export type MailFile = Outgoing["files"][number];
