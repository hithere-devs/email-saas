# Follow-ups

Writes again when nobody answers. Off until it is turned on under Settings, What you use.

- **Plans.** Up to six steps each. A step has the days after the one before, when it applies (no answer, not opened, opened, clicked), who writes it (the AI, the AI as told, or fixed words with `{first name}`, `{name}`, `{subject}`, `{date}`, `{my first name}`), and an optional new subject. Three plans to start with. A plan that is at work keeps the steps it started with.
- **When a step is due.** It asks first, puts the text in Drafts, or sends by itself. Set for everything, and for each email. Sending by itself still waits for the person when the text has a gap, the AI does not answer after three tries, or the day passed more than three days ago.
- **Starting.** By choice in the composer, a quick answer, a sent conversation or the Sent page. Or by itself: mail the agent sends to three people or more, first emails to someone new, or everything sent. Mailboxes can be chosen, and addresses and domains left out. Mail to more than five people is never chased by itself.
- **Stopping.** An answer or a failed delivery always ends it. This is checked when a step is due, when the person says yes, and again right before the email leaves, after fetching the latest mail from Gmail. If the mailbox can't be read, the email waits ten minutes. By choice also: they wrote in another conversation, the conversation was marked done, a link was clicked.
- **Automatic replies.** Wait longer (the text is written again later), count as an answer, or are ignored.
- **When they leave.** Hours, weekdays and a most per day, in the person's time zone. With sender health on, its limits apply too.
- **The page** `/mail/followups` lists what waits, what comes and how it ended. Settings show how often each plan was answered.
- **The agent** can start, list and stop follow-ups and save plans. Starting and saving ask first.

## Limits

- Opens and clicks need tracked mail. Without it, "not opened" counts as no answer, and steps for opened or clicked mail are left out.
- One plan at a time for each conversation. While one is at work, autopilot writes no nudge there.
- Only what this app sent or fetched is known. An answer to another address of the same person is not seen.
