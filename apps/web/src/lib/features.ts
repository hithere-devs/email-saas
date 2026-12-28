import {
  ArrowBendUpRight,
  CalendarBlank,
  DeviceMobile,
  FileText,
  Heartbeat,
  type Icon,
  Plugs,
  UsersFour,
  UsersThree,
} from "@phosphor-icons/react";
import type { Features } from "./trpc";

export type FeatureName = keyof Features;
export type FeatureInfo = {
  id: FeatureName;
  name: string;
  line: string;
  icon: Icon;
  place: boolean;
};

/** What can be turned on, in the order of the settings. Some have a page of their own. */
export const featureList: FeatureInfo[] = [
  {
    id: "followups",
    name: "Follow-ups",
    line: "Writes again when nobody answers, as often and in the way you choose.",
    icon: ArrowBendUpRight,
    place: true,
  },
  {
    id: "calendar",
    name: "Calendar",
    line: "Your day beside your mail, free times in replies, and invitations you can answer here.",
    icon: CalendarBlank,
    place: true,
  },
  {
    id: "people",
    name: "People",
    line: "A page for each person: every email, what they opened, and your notes.",
    icon: UsersThree,
    place: true,
  },
  {
    id: "health",
    name: "Sender health",
    line: "Checks that your mail arrives, and builds up slowly before you send a lot.",
    icon: Heartbeat,
    place: true,
  },
  {
    id: "documents",
    name: "Reading files",
    line: "Reads PDF, Excel, Word and other files, so AI and search know what is in them.",
    icon: FileText,
    place: false,
  },
  {
    id: "phone",
    name: "Phone",
    line: "Notifications for the app on your phone, about the things you pick.",
    icon: DeviceMobile,
    place: false,
  },
  {
    id: "services",
    name: "Other mail services",
    line: "Outlook, Microsoft 365 and any mailbox with IMAP, next to Gmail.",
    icon: Plugs,
    place: false,
  },
  {
    id: "team",
    name: "Shared mailboxes",
    line: "Work on one mailbox with other people: who answers what, and notes between you.",
    icon: UsersFour,
    place: true,
  },
];
export const featureInfo = (id: FeatureName) => featureList.find((f) => f.id === id) as FeatureInfo;
