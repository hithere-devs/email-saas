# Calendar

Your day beside your mail. Off until you turn it on under Settings, What you use, Calendar.

## What it does

- **Calendars** from Google, from any private address that ends in .ics (Outlook, iCloud and most others have one; these are only read), or kept in this app.
- **A page** with day, week and list. Events can be made, changed, moved and deleted, with guests, a place, a Google Meet link, a reminder and repeating. For a series you choose: only this one, this and later ones, or all.
- **Guests hear about it only from a button that says so.** At Google, Google writes to them. For a calendar kept here they get a normal invitation by email, which waits for the undo time like any other mail.
- **Invitations in mail** show as a card with your own time, who else comes, what is at the same time, and Yes, Maybe, No, a note, or another time. The answer goes through Google when the event is on that calendar, and as a standard reply by email otherwise.
- **Free times.** "Offer times" puts times you really have free into a reply or a new message. Ready answers to "when can we meet" use them too. Right before sending they are checked again, and you are warned when one was taken.
- **The agent** can read the calendar, find free times (also around what others cannot), and plan, change, delete and answer. Anything another person would hear about asks you first, like sending does.
- **Reminders** before an event, a daily overview, and answers of guests go to your phone when its notifications are on. The next event stands on top of Today.

## Google

1. In the Google console of the app, open **APIs and services, Library** and turn on the **Google Calendar API**.
2. Under **Data access**, add the scopes `calendar.events` and `calendar.calendarlist.readonly`.
3. In the app, open Settings, Calendar and choose the address. Google asks for mail and calendar together. Leave every box ticked.

There are no new settings in `.env`. The redirect address is the one Gmail already uses.

Only what is needed is asked for: the list of calendars, and seeing and changing events. When a box is left out, the app says so. If it was the box for mail, the mailbox asks to be connected again. Removing a mailbox gives back Google's access for its calendar as well.

## Settings

- **Look:** which calendars show, start view, first day of the week, clock, declined events.
- **New events:** which calendar, usual length, Meet link.
- **Time for others:** which calendars make you busy, hours for each weekday, time free before and after, shortest notice, how far ahead, start minutes, most meetings a day, whether a maybe counts.
- **Offering times:** how many and on how many days, the words around them, list or sentence, time zone and a second one, use in ready answers, keeping offered times free and for how long.
- **Invitations:** ask, or put them on the calendar as a maybe; hide answered ones; mark the mail done.
- **Reminders:** before events, when guests answer, the day ahead, the line in Today.
- **Checking:** how often to look for changes.

## How it works

- Google is asked for changes with its bookmark (`syncToken`), every five minutes unless you choose otherwise. When Google has forgotten the bookmark, everything is read again. Nothing older than a year is fetched.
- A series is stored once, with the times that differ from it. The others are worked out on the clock of the place it was planned in, so nine o'clock stays nine when the clocks change. Whole days are stored as days, so they do not move when you travel.
- Free times are worked out in code. A model only copies them.
- An update or a cancellation by mail changes something only when it comes from the address that sent the first invitation, or from the organizer it names, and when it is newer than what is known. An answer counts only when it comes from the guest it is about.

## Limits

- The check of the sender trusts what the mail service lets through to the inbox.
- Invitations written inside mail that was imported before this version are not recognized. Files that end in .ics are, for 60 days back.
- Proposing another time is sent as mail with a calendar part. Not every program shows a button for it, so the text says it too.
- Files that end in .ics are fetched from Gmail only.
- Tasks, booking pages and rooms are not part of it.
