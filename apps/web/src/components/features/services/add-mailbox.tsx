import { At, GoogleLogo, type Icon, MicrosoftOutlookLogo } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { saveMailbox } from "@/lib/scope";
import { useTRPC } from "@/lib/trpc";
import { ConnectGmail } from "../../connect-gmail";
import { ConnectOutlook } from "./connect-outlook";
import { ImapForm } from "./imap-form";

/** Opens a mailbox that was just added, the way it goes after Google. */
export function openAdded(id: string) {
  saveMailbox(id);
  window.location.assign("/mail/today");
}

/** The kinds of mailbox that can be added, each with its own way in. */
export function AddMailboxChoices() {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.services.choices.queryOptions());
  const [form, setForm] = useState(false);
  if (!data) return null;
  if (form)
    return (
      <section aria-label="Add another service" className="page border-t pt-5">
        <h2 className="mb-4 text-lg font-semibold">Add a mailbox from another service</h2>
        <ImapForm can={data} onDone={openAdded} onCancel={() => setForm(false)} />
      </section>
    );
  return (
    <section aria-label="Add another mailbox">
      <h2 className="mb-2 text-lg font-semibold">Add another mailbox</h2>
      <ul className="border-t">
        {data.gmail && (
          <Way icon={GoogleLogo} name="Gmail" text="Personal or with your company's address.">
            <ConnectGmail className="btn btn-line">Add Gmail</ConnectGmail>
          </Way>
        )}
        {data.outlook ? (
          <Way
            icon={MicrosoftOutlookLogo}
            name="Outlook"
            text="Outlook.com, Hotmail and Microsoft 365."
          >
            <ConnectOutlook className="btn btn-line">Add Outlook</ConnectOutlook>
          </Way>
        ) : (
          !data.microsoft && (
            <Way
              icon={MicrosoftOutlookLogo}
              name="Outlook"
              text="This server has to be known to Microsoft first. Whoever runs it can set that up."
            />
          )
        )}
        {data.imap && (
          <Way
            icon={At}
            name="Another service"
            text="iCloud, Yahoo, Fastmail, Zoho, your company or anything else with IMAP."
          >
            <button type="button" className="btn btn-line" onClick={() => setForm(true)}>
              Add by address
            </button>
          </Way>
        )}
      </ul>
    </section>
  );
}

function Way({
  icon: WayIcon,
  name,
  text,
  children,
}: {
  icon: Icon;
  name: string;
  text: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 border-b py-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <WayIcon size={24} className="shrink-0 text-soft" aria-hidden="true" />
      <span>
        <span className="block text-lg font-semibold">{name}</span>
        <span className="block text-pretty text-soft">{text}</span>
      </span>
      {children && <span className="max-sm:col-start-2">{children}</span>}
    </li>
  );
}

/** For someone who has no mailbox yet, and so no way to the settings where this is turned on. */
export function FirstOther() {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.services.choices.queryOptions());
  const [form, setForm] = useState(false);
  if (!data) return null;
  if (!form)
    return (
      <button type="button" className="btn btn-line" onClick={() => setForm(true)}>
        Use another mail service
      </button>
    );
  return (
    <div className="mt-4 w-full border-t pt-6">
      <ImapForm turnOn can={data} onDone={openAdded} onCancel={() => setForm(false)} />
    </div>
  );
}
