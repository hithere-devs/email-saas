import { useLoaderData } from "@tanstack/react-router";
import { MailApp } from "@/components/mail/app";
import { usePageTitle } from "@/lib/use-page-title";

export function Mail() {
  const { user } = useLoaderData({ from: "/mail" });
  usePageTitle("Mail");
  return (
    <MailApp
      user={{
        name: user.name,
        email: user.email,
        isGuest: "isAnonymous" in user && user.isAnonymous === true,
      }}
    />
  );
}
