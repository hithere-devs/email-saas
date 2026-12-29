# Shared mailboxes

Work on one mailbox with other people: who answers what, and notes between you. Off until someone turns it on in Settings, What you use.

## How it works

1. The owner of a mailbox shares it. That alone shows it to nobody.
2. They make an invitation: a link that works once, for the chosen mailboxes and one role, until a date they pick. It can be for one address only. The app sends nothing by itself. The link is shown once, to copy or to write a mail with.
3. Whoever opens the link makes an account or signs in, and is in. On a private server (`SIGN_UPS=off`) such a link is the only way for a new person to get an account.

Turning the feature off pauses sharing at once: the others lose access, and nothing is deleted. Stopping to share one mailbox is final and removes the people from it.

## Who can do what

|                                                       | Can read | Can answer | Can manage | Owner |
| ----------------------------------------------------- | -------- | ---------- | ---------- | ----- |
| See mail, files, notes, who has what                  | yes      | yes        | yes        | yes   |
| Own read and star marks, own notes                    | yes      | yes        | yes        | yes   |
| Answer, write, file, hand out conversations           |          | yes        | yes        | yes   |
| Rules, settings, people, invitations                  |          |            | yes        | yes   |
| What the owner wrote about themselves and their style |          |            | yes        | yes   |
| Connect again, remove, stop sharing                   |          |            |            | yes   |

Private to each person, whatever their role: drafts, files not sent yet, preferences, features, agent tasks, memory, skills, connections, and other mailboxes. Nobody ever sees how a mailbox signs in.

`apps/server/src/mail/access.ts` is the only place that decides this. `may(userId, right, column)` limits a query to mailboxes where someone has a right, `boxesFor` lists them, and `findMailbox(..., right)` checks one. `ownedBy` means strictly their own, so code that uses it never touches shared mail. `features/team/access.test.ts` calls every procedure as an owner, a manager, an answerer, a reader, someone who was removed and a stranger. A new procedure makes that test fail until it is listed there.

## In a conversation

- **Who has it.** Take it (`I`), give it to someone (`G`), or let go. Lists show their initials.
- **State.** Open, waiting or closed. This is the conversation's own lane and Done, so the two never disagree.
- **Notes** (`N`) stay in the app. `@Name` tells someone.
- **Who is there.** A line says who is reading or writing an answer right now.
- **Second answers.** Before sending, the app checks whether someone else is writing or has just answered, and asks first.
- **What happened.** Who gave, took, answered, approved or closed it, and when.

The page `/mail/team` lists mail by who has it: mine, nobody's, everyone's, waiting too long, notes to you, and answers that need a yes. Below are the people with what they have open and how fast they usually answer.

## Settings for a mailbox

Kept with the mailbox and the same for everyone in it: the name on answers, one signature or each their own, a second person's yes before mail leaves, read marks apart or shared, the warning before a second answer, whoever answers first has it, what an answer does to the state, notes by readers, handing out (in turn, to who has the least, by sender, address or words), what to do when nobody is at work, cover for people who are away, when mail has waited too long, and reminders.

Each person sets for themselves: name, signature, away, working hours, whether they get mail handed out, what Today asks about, initials in lists, whether others see them reading, and what their phone tells them.

## Limits

- Autopilot reads and sorts a shared mailbox once, with the owner's settings and rules.
- The agent of a member works with shared mail within that member's role. Its tasks stay private.
- An answer sent straight from Gmail shows the name in the mail, because the app cannot know who wrote it.
- "Just answered" is checked when Send is pressed. Two people who press it in the same second both get through.
- Reminders and news go to phones. Without phone notifications they show only on the page.
- Invitations are not tied to a verified address: with a password, whoever has the link can type the address it is for.
