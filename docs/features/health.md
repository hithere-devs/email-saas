# Sender health

Helps mail arrive. Off until it is turned on under Settings, What you use.

- **The domain.** Reads SPF, DKIM, DMARC and MX from public DNS and gives the exact record to add. Lists that point to other lists are followed. DKIM counts as fine when Gmail said so about received mail from the same domain, or when a key is found under a usual name. Addresses like gmail.com are left to their service. Looked at again every few hours or days, with news when something breaks.
- **Spam lists** (optional): Spamhaus DBL, SURBL and URIBL. Each has a test entry that is asked first. If that does not answer properly, the result is "unknown".
- **Building up.** A number for the first day, how many more each day, and a top, for all mailboxes or each on its own. It grows on days that were used and starts over after 30 quiet days. Also: time between two emails with some variation, and a most per receiving domain.
- **What it applies to.** New mail the agent writes and follow-ups. Mail written by hand always leaves at once, unless that is turned on too. What does not fit moves to the next free moment, is listed with the reason, and is never dropped.
- **Failures.** Automatic mail pauses, or only a warning comes, when more than a chosen share of the last emails failed (three at least). After "Go on", waiting mail gets new times.
- **Never write to.** Addresses and domains, filled from addresses that do not exist, from opt-outs and by hand. Checked when the agent plans, when a follow-up is due and right before sending. Writing by hand only shows a warning.
- **Opting out** (optional). A line under automatic mail to one person, plus `List-Unsubscribe` with one click. The link is signed and holds no more than the mailbox and the address. Opening it changes nothing, because scanners open links. It is only added when `APP_URL` is public. A tracking relay is not enough.
- **Before sending.** Advice on many links, shouting, links that lead elsewhere than they say, and mail that is only a picture. It never stops anyone.
- **The agent** can look at all of this and change the never write to list.

## Limits

- The numbers know only mail sent from this app or synced from Gmail. Mail sent elsewhere does not count toward the daily limit.
- "Arrived" means that no server reported a failure. Whether it landed in spam can't be known.
