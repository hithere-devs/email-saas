# Other mail services

Outlook, Microsoft 365 and any mailbox with IMAP, next to Gmail. Everything in the app works the same for all of them: Today, lanes, autopilot, notices, search, tracking, failed deliveries, undo, files and the agent.

Turn it on in Settings, What you use, **Other mail services**. While it is off, nothing is offered. When you turn it off later, those mailboxes pause and keep their mail.

## Adding a mailbox

**iCloud, Yahoo, Fastmail and others.** Type the address. The app knows the common services, and finds the settings of most others by asking their domain and Thunderbird's public list. Only the domain is asked about, never your whole address. Then enter an app password.

Most services want a password made just for this app:

| Service     | Where to make it                                                                  |
| ----------- | --------------------------------------------------------------------------------- |
| iCloud      | account.apple.com, Sign-In and Security, App-Specific Passwords                   |
| Yahoo, AOL  | Account security, Generate app password                                           |
| Fastmail    | Settings, Privacy & Security, Manage app passwords. Choose Mail                   |
| Zoho Mail   | Turn on IMAP in the mail settings. With two-step sign-in, Security, App passwords |
| GMX, WEB.DE | Allow POP3 and IMAP in the settings. Your usual password works                    |
| Yandex      | Turn on IMAP, then Security, App passwords                                        |

Proton and Tuta can't be added. They encrypt mail so that only their own apps can read it. Proton's Bridge app only works on the computer it runs on.

**Outlook and Microsoft 365.** Sign in at Microsoft. The server has to be registered there first.

## Registering this server with Microsoft

Once for each server. Free, about ten minutes.

1. Open [entra.microsoft.com](https://entra.microsoft.com) and go to **App registrations**, **New registration**. A personal account may be asked to create a free directory first.
2. Name it. Under **Supported account types** choose accounts in any organizational directory **and personal Microsoft accounts**.
3. Under **Redirect URI** choose **Web** and enter `https://<your address>/api/auth/callback/microsoft`. On your own computer: `http://localhost:3000/api/auth/callback/microsoft`.
4. Copy the **Application (client) ID** to `MICROSOFT_CLIENT_ID`.
5. Under **Certificates & secrets** make a new client secret. Copy its **Value**, not its ID, to `MICROSOFT_CLIENT_SECRET`. It runs out after 24 months at most, so note the date.
6. Under **API permissions**, **Microsoft Graph**, **Delegated permissions**, add `Mail.ReadWrite`, `Mail.Send`, `User.Read`, `offline_access`, `openid`, `email` and `profile`.
7. Restart the server. On AWS set both values with `node deploy/set.mjs MICROSOFT_CLIENT_ID` and `node deploy/set.mjs MICROSOFT_CLIENT_SECRET`.

A company can require its administrator to allow new apps first. Put your directory's ID in `MICROSOFT_TENANT` to allow only that company.

## What you can choose

For all of these mailboxes: how often to look (15 seconds to 15 minutes), an open line for new mail at once, how far back to import, up to which size files come along, matching loose replies by subject, which services can be added, and a notification when a mailbox is disconnected.

For each mailbox: which folders come in, whether finished mail stays, goes to the archive or to a folder you pick, whether thrown away mail also goes to the trash there, whether a copy of sent mail is added, and the password and servers. New mailboxes start with the choices you make under Other mail services.

## How it is kept safe

- Passwords are encrypted in the database and never go back to the browser or into the log.
- Connections are always encrypted. If that fails, the app stops instead of going on in plain text.
- Server names that lead to a private network are refused, and the connection goes to the very address that was checked.
- Microsoft only gives access to mail. The app never sees that password.

## Limits

- Outlook is asked for new mail at the pace you choose. Microsoft's push messages are not used.
- From one Outlook folder at most 5,000 of the newest messages come in at first. That is Microsoft's limit.
- IMAP has no conversations of its own. They are put together from the headers of the messages.
- Shared and delegated Outlook mailboxes, and IMAP with a Google or Microsoft sign-in, are not supported.
- For people who run it: `MAIL_TEST_HOST` lets a development copy reach a mail server on the same computer. It has no effect in production.

## For developers

`apps/server/src/mail/service.ts` describes what the app asks of a mail service. Gmail (`gmail/sync.ts`), Outlook and IMAP (`features/services/`) each implement it. States are named the way Gmail names them. Services with folders keep track of what lies where in `mail_place`, so a message keeps its identity when it moves or when a server gives out new numbers. The tests talk to a real small IMAP and SMTP server.
