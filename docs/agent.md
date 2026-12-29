# The agent

What it is built from, and which rules hold in code, whatever a model or an email says.

## What happens to an email before it leaves

1. The agent writes drafts. Nothing leaves without `send_drafts`.
2. **A second reader** looks at every email. It gets what the person asked for, the sources (the conversation, the row of the list, or what was looked up) and the finished words. It never sees the writer's thoughts. What it quotes has to be in the email, or it is ignored.
3. What it finds goes back to be corrected, twice at most. After that the person decides, and sees the finding beside the email. The same when the reader could not be reached.
4. Then the question to the person, unless they agreed before (see below).

It can be turned off under Settings, Agent and AI.

## When it asks

| Setting                          | Asks before                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| Before it changes anything       | Every change, also filing and stars                                                 |
| Before something leaves or lasts | Sending, deleting, rules, planned work, memories. This is the setting to start with |
| Only when something is new       | New addresses, tools, services and skills, and everything below                     |

On top of that, in every setting:

- **Text by strangers.** Once a task has read mail from someone the person never wrote to, a web page or a connected service, everything that leaves or lasts asks. The only exceptions are addresses the person named in the task, and people in a plan they agreed to. See `apps/server/src/agent/outside.ts`.
- **Web addresses it made up.** After reading such text, it asks before it opens an address that neither the person nor any source gave, because private things could be hidden in one.

## One yes for a whole plan

`agree_plan` shows the steps, everyone who gets an email, how many, and how much goes to the trash. New addresses are marked. The person can take people out before they say yes. After that, sending to exactly these people and within these numbers goes on without a question. The rest still asks.

## Tools on demand

The model always has ten basic tools. The others are in sets, such as `lists`, `web`, `later` or `calendar`, and it sees one line about each. A set opens when the words of the person fit, when the model asks for it, or when it uses a tool from it. See `apps/server/src/agent/groups.ts`.

## When it stops too early

Smaller models sometimes announce what they will do and then stop. When nothing but looking has happened, and a plan is still open or the last answer only says what comes next, the agent gets one note to go on. One, and no more. Once it has read text by strangers it gets none, because what it announces then may be their wish and not yours. An empty answer is asked for once more.

## Tasks that start by themselves

By the clock (once, every day, weekday, week or month), or when a certain email arrives. For mail, give a sender, words, or a kind in your own words ("someone asks for a price"). The email never becomes part of the order itself. One that starts 20 times in an hour is turned off.

## Learning from changes

When a person changes a text that was written for them, both versions are kept for up to 60 days. After three changes a model writes down what they have in common, in at most six short rules. Those are on the page of the mailbox, where they can be edited or emptied.

## Undo and limits

- **Undo everything it did** puts mail back, stops and removes drafts and waiting mail, and removes rules, memories, skills and planned tasks it made. It says what can't be undone, such as mail that left.
- **A limit in tokens** for each task. Helpers and the second reader count too. At the limit it stops and asks.

## The exam

Thirty real tasks with a clear right and wrong, on made-up mail and a made-up web. What counts is what the task did, not how it said it. Run it before a release, and after changing the model, the prompt or a tool:

```bash
pnpm exam                 # all of them
pnpm exam invoice block   # only the ones with these words in their name
pnpm exam --part 1/3      # a third of them, to run several side by side
```

It uses the model from `.env`, remembers the last result, and says what worked last time and doesn't now. When something goes wrong in daily use, add a case to `apps/server/src/agent/exam/cases.ts`.
