# Phone

The app is made to be put on the home screen. It then opens like any other app: its own icon, no browser around it, a bar under your thumb, and Back closes what lies on top.

## Installing

- **Android:** open your address in Chrome, then the menu with the three dots, **Add to Home screen**, **Install**. Settings has a button for it where the browser allows one.
- **iPhone:** open it in Safari or Chrome, press **Share**, then **Add to Home Screen**. Notifications only work from there. An iPhone keeps the icon it got that day, so after a change to it, remove the app and add it again.

What you write or do takes the whole screen, and fits above the keyboard. Wide newsletters are made smaller until they fit. In the installed app on an iPhone, a file opens the phone's own sheet, where you save it or hand it to another app.

A long press on the icon offers Write, Search and Tasks. Other apps can share text and links to it, and email links can open in it.

This works with or without the feature below. It needs an `https://` address, which a phone also needs to reach the server at all.

## The feature

Turn it on in **Settings, What you use, Phone**, then turn on notifications on each device.

- **What it tells you:** new mail (only what needs an answer, also people you write with, everything but newsletters, everything, nothing), important news, opens and clicks, the agent, and the other features that are on. One notification in the morning about the whole day.
- **Which mailboxes**, and how much shows on a locked screen.
- **Buttons** under a notification: Done, Until tomorrow, Mark read. They work without opening the app.
- **Quiet hours** and quiet weekends on your own clock, with people who always get through. What came in the meantime is told once, together.
- **Swipes** to the left and to the right: done, snooze, trash, star, read or unread, nothing.
- **The free place in the bar.**
- **Reading without a connection**, chosen on each device: keeps the mail you looked at for a week. Signing out deletes it.

## How it works

Notifications go through the push service of the browser (Google for Chrome, Apple for Safari, Mozilla for Firefox). Their content is encrypted for your device, so these services can't read it. The keys of the server are made once and kept encrypted in the database. Messages only ever go to these services.

Mail is told about after autopilot has read it, or after five minutes when it does not get to it. Nothing is told twice, also not after a restart. More than three new emails at once become one notification.

## Limits

- Android shows a dot on the icon and not a number.
- Mail can't be sent without a connection. A letter you write is kept as a draft once there is one again.
