import { useQueryClient } from "@tanstack/react-query";
import { useLoaderData } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { MailApp } from "@/components/mail/app";
import { keepsMail, startKeeping } from "@/lib/keep-mail";
import { usePageTitle } from "@/lib/use-page-title";

export function Mail() {
  const { user } = useLoaderData({ from: "/mail" });
  usePageTitle("Mail");
  const client = useQueryClient();
  const [ready, setReady] = useState(() => !keepsMail());
  useEffect(() => {
    let stop = () => {};
    let left = false;
    startKeeping(client, user.id).then((end) => {
      if (left) return end();
      stop = end;
      setReady(true);
    });
    return () => {
      left = true;
      stop();
    };
  }, [client, user.id]);
  if (!ready) return null;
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
