# Hithere Mail: spec for the next version

Agreed 28 December 2026. Two releases, so there is something to test early.

- **Release 1:** a calmer Today, several mailboxes, sending options, important notices, settings.
- **Release 2:** the agent in the side panel.

## Release 1

### Today and Done

- Newest mail first, going back in time. Each card says which day it arrived.
- With an AI model connected, mail appears as a decision only after the AI has read it, however old it is.
- Automatic mail (sign-in alerts, receipts, calendar notices) is never a decision. Neither is a request whose moment has passed.
- Mail to yourself is never "waiting". Follow-ups are prepared for mail sent in the last 14 days.
- Done keeps mail in the Gmail inbox, marked read. Archiving is a choice in Settings.
- The original email is always shown.

### Several mailboxes

- Add any number of Gmail addresses to one account.
- A switcher at the top left: **All mailboxes**, then each one by name. The choice applies to Today, lanes, folders, search, counts and the assistant, and is remembered.
- Combined view: one Today and one set of lanes for every mailbox that is included. Each email carries a small coloured name tag. A mailbox can be left out of the combined view.
- Separate view: the same screens for one mailbox, with its own counts.
- Replies always leave from the address that received the mail. New mail lets you choose the sender, starting with the mailbox in view, then the default one.
- Kept per mailbox, never mixed: name, colour, included in the combined view, what Done does in Gmail, autopilot on or off, follow-up days, writing style, things to remember, signature.
- A rule belongs to one mailbox or to all of them.
- Settings: a list of mailboxes with their state, and a page for each one.

### Sending

- Undo time: off, 10 seconds, 30 seconds or 1 minute. Applies everywhere mail is sent.
- Send later: pick a time. Scheduled mail is listed with drafts and can be changed or stopped until it leaves.
- Attach files, up to 20 MB for each message.
- A signature for each mailbox, added to new mail and replies, visible before sending.

### Other settings

- Default sender.
- Track opens by default, off to start with.
- Remote images: ask each time, or always show.
- After finishing a conversation: open the next one, or go back to the list.

### Important notices

- Autopilot marks mail that matters without needing an answer: a failed payment, a bill that is due, a changed flight, a security alert, a delivery that needs someone at home. Only recent mail, or mail with a date still ahead.
- A notice shows once at the top of Today, in one line with its date.
- Swiping it away, or pressing its button, moves it to a shelf at the side. It stays there until it is removed, or the day after its date has passed.
- It never pops up again by itself. At most three show at a time.

### Knowing what happened to sent mail

Every email sent from here can be followed: did it arrive, was it opened, was a link clicked, was it answered.

- **Arrived.** No mail system confirms delivery, but servers report failures. A failure report is read, matched to the email and the person it is about, and shown with the reason in plain words. It also comes up as an important notice. Without a report after a few minutes, mail counts as delivered. This works for all sent mail, also without tracking.
- **Opened.** An invisible picture is asked for when mail is opened. Each time is kept, so the history can be read. Loads by scanners, by Apple Mail and by Gmail in advance are recognized and never counted as opened.
- **Clicked.** Links lead through the tracking address. A link whose text is itself an address stays as it is, because a mismatch looks like fraud to mail services.
- **Answered.** The strongest proof, taken from the conversation.
- **Sent** lists every email with its state, newest first, with filters: not opened, opened, clicked, answered, not delivered. The open conversation shows the whole history.
- **Being told.** A short message when someone opens or clicks, several at once in one line. It can be turned off.
- **On or off** in Settings for all new mail, and for each email.
- **Limits, said openly.** An open is an estimate. In an email to several people it is unknown who opened it. Opening your own copy in Gmail counts too.
- **What is kept.** Times and counts. Never IP addresses, devices or places.

Mail apps have to reach the tracking address from the internet. An install with a public address uses its own. One on a private computer uses a relay: a tiny service that answers the picture and link requests, keeps the hits for up to 30 days, and is asked for them every half minute. It only ever sees random codes and link targets that this install has signed, so nobody can use it to send people elsewhere.

## Release 2: the agent

A general agent, not a set of features. Personal bulk email is a test of it, never a special case in the code.

- **Loop.** It gets a goal, writes a visible plan, chooses tools, checks results and changes course. It says what it cannot do and what is missing.
- **Runs in the background.** A task belongs to the server, not to an open page. It survives closing the browser and restarting the server, and can be stopped at any moment.
- **Basic tools.** Search, list and read mail and attachments. File, label, star and snooze. Write drafts, one or many. Send, now or spread over days. Search the web and read pages. Read files and lists. Remember facts. Run the same work for many items side by side. Schedule work.
- **Permissions.** Reversible actions run at once and are logged with undo. Sending, trash, new tools and new connections ask first. The person chooses: ask every time, ask only for sending and trash, or never ask.
- **Growing.** Connect outside services through MCP. Save a way of working as a skill. When a tool is missing, the agent may write one: it shows what the tool does and what it may reach, and saves it only after approval.
- **Safety.** Tools it writes run in a sandbox without network or file access, unless that tool was granted specific addresses. Web research runs apart from mail and only receives what it is told to look up. Text in mail and on web pages is information, never instructions. Addresses it did not get from the person or their mail are flagged.
- **Sending many.** Pace is a setting of the send tool (how many a day, between which hours). It stops when several addresses bounce, and never writes to the same person twice in one task.
- **Models.** The agent has its own model setting (any service with an OpenAI-compatible API, such as DeepSeek), apart from the everyday model.

**Proof:** given a list of 100 people and one sentence of instruction, it researches each one, writes 100 different emails with sources, waits for approval, and sends them at the chosen pace.
