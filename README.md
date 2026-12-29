# Hithere Mail

Open source email that shows what each message wants from you.

Most inboxes list subject lines. Hithere Mail leads with the request ("Approve the $10,500 budget"), its deadline, and a reply that's ready to edit. Mail is sorted into four lanes: **Reply**, **Waiting**, **Read** and **Rest**.

> **Early development.** Gmail and IMAP work. Outlook is built, but not yet tried with a real account. Keep using your mail app alongside it for now: both stay in step.

## What works

- **Several mailboxes** in one app: see them together or one at a time, each with its own name, color, writing style, signature and rules
- **Today**, a queue of decisions, newest first. Each email comes with finished answers, so clearing one takes two keys
- **Autopilot** reads new mail as it arrives: it sorts, summarizes, finds deadlines and prepares replies in the way you write
- **Important notices**, such as a failed payment or a changed flight, at the top of Today. Put one aside and it stays on a shelf until you remove it or its date has passed
- **Follow-ups** for people who haven't answered, and reminders of things you promised in your own replies
- **Rules in plain words**, tried out on your real mail before you save them, with a log and undo
- **[Newsletters](docs/features/newsletters.md)** you never read, in one list, to leave many of them at once
- **Block anyone**, and a spam folder that stays in step with your mail service
- **Saved texts** you write again and again, with the name filled in
- **An agent** you give a goal in your own words, from "tell Jonas 60 days is fine" to "write to these 100 people, each one after reading their website". It plans, works in the background, and asks before it sends. A second reader checks every email first
- **Made for a phone too:** put it on your home screen, with a bar under your thumb, swipes, notifications and mail you can read without a connection
- Four lanes, plus snooze, star, done, trash and undo
- Replies and new messages, saved as you type, with up to a minute to take back a send
- Send later, and attach files up to 20 MB for each message
- Search across all mail, with filters like `from:maya has:attachment after:2026-12-01`, and through years of older mail at the mail service itself
- **What became of sent mail:** delivered or not and why, opened, clicked, answered, for each email and in one overview. Tracking is off until you turn it on, for one message or for all
- Any AI model, including one on your own computer
- Keyboard control for everything (press `?`), light and dark themes

### Features you turn on

Each has its own switch and settings under **Settings, What you use**. All of them start off, and do nothing until you say so.

| Feature                                             | What it does                                                                                                          |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [Follow-ups](docs/features/followups.md)            | Writes again when nobody answers: plans with steps, asked first, as drafts, or by itself. An answer always stops them |
| [Calendar](docs/features/calendar.md)               | Your day beside your mail, free times in replies, and invitations you can answer                                      |
| [People](docs/features/people.md)                   | A page for each person: every email, files, notes, tags, and reminders to keep in touch                               |
| [Sender health](docs/features/health.md)            | Checks SPF, DKIM and DMARC, builds up slowly, stops when mail bounces, and keeps a never write to list                |
| [Reading files](docs/features/documents.md)         | Looks inside PDF, Excel, Word and PowerPoint files, for you, search and the AI                                        |
| [Phone](docs/features/phone.md)                     | Notifications you choose, quiet hours, and what swipes do                                                             |
| [Other mail services](docs/features/services.md)    | Outlook, Microsoft 365 and any mailbox with IMAP                                                                      |
| [Shared mailboxes](docs/features/team.md)           | Work on one mailbox with others: who answers what, notes, and a second yes before mail leaves                         |
| [Promises](docs/features/promises.md)               | What you said you would do and what others owe you, found in your mail                                                |
| [Who gets in](docs/features/screener.md)            | People who write for the first time wait until you let them in                                                        |
| [Vacation reply](docs/features/away.md)             | Tells people that you are away, once each, and stops on the day you choose                                            |
| [Voice](docs/features/voice.md)                     | Speak instead of typing, and hear the answers of the agent                                                            |
| [Claude, ChatGPT and others](docs/features/apps.md) | Lets other apps look at your mail and write drafts, after you say yes                                                 |

## Start developing

You need Node 22.12 or newer and [pnpm](https://pnpm.io). No database, Docker or keys.

```bash
git clone https://github.com/hithere-devs/email-saas.git
cd email-saas
pnpm install
pnpm dev
```

Open http://localhost:3000 and choose **Try the sample inbox**.

To use AI on your own machine, install [Ollama](https://ollama.com), copy `.env.example` to `.env`, and set:

```bash
AI_BASE_URL=http://localhost:11434/v1
AI_MODEL=qwen3.6:27b
```

| Command                       | What it does                                            |
| ----------------------------- | ------------------------------------------------------- |
| `pnpm dev`                    | Runs the frontend on port 3000 and the API on port 4000 |
| `pnpm test`                   | Runs all tests                                          |
| `pnpm typecheck`, `pnpm lint` | Checks types and style                                  |
| `pnpm format`                 | Fixes style                                             |
| `pnpm exam`                   | Gives the agent 30 real tasks and checks what it did    |
| `pnpm db:generate`            | Creates a migration after you change `schema.ts`        |

## The agent

It isn't a set of fixed commands. It gets a goal, chooses its tools, checks the results and changes course. Tasks run on the server, so they carry on when you close the page or restart it.

- **Tools:** search, read and file mail, write and send, read files and lists, look things up on the web, remember, and plan work for later, for every week, or for each time a certain email arrives. It opens them as it needs them, so a small model isn't lost among fifty.
- **Many at once:** give it a CSV. Helpers work through the rows side by side, and each one sees only its own row.
- **It asks first** before it sends, deletes or gains a new ability. In Settings you can have it ask for every change, or for almost none. For bigger work it shows the whole plan and needs one yes.
- **A second reader** compares every email with what you asked for and the sources, before you see it.
- **Undo a whole task** with one button, and set how much one task may use.
- **It learns** from what you change in the texts it wrote.
- **Sending many** is spread over your working hours, at a number a day you choose. It stops when addresses bounce, and never writes to the same person twice in one task.
- **It grows:** connect services that speak [MCP](https://modelcontextprotocol.io), save a way of working as a skill, or let it write a tool that is missing. You see the code before it is saved.

[How the agent works](docs/agent.md) has the rules that hold in code, and the exam to run before a release.

A small model on your own computer handles everyday tasks. For long ones, set `AGENT_BASE_URL`, `AGENT_MODEL` and `AGENT_API_KEY` to a stronger one, and `AGENT_CONTEXT` to what it can hold.

For web search, set `BRAVE_API_KEY` or `TAVILY_API_KEY`, or run your own [SearXNG](https://docs.searxng.org), which is free and needs no account:

```bash
docker compose --profile search up search --detach
```

Then set `SEARCH_URL=http://localhost:8888`, or `http://search:8080` when the app itself runs in Docker.

## Tracking sent mail

The **Sent** page shows what became of every email, and the open conversation shows its history.

| It says       | Because                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------- |
| Delivered     | No mail server reported a problem within a few minutes. Nothing in email confirms more than that    |
| Not delivered | A mail server sent a failure report. The reason is shown, and it comes up at the top of Today       |
| Opened        | The invisible picture was loaded. Loads by Apple Mail, Gmail and scanners in advance aren't counted |
| Clicked       | A link was followed through the tracking address                                                    |
| Answered      | A person wrote back                                                                                 |

Failures and answers work for all mail. Opens and clicks need tracking, which you turn on under **Settings**, **Sending**, and an address that other people's mail apps can reach:

- **Your install has a public address** (`APP_URL`): nothing to do.
- **It runs on your own computer:** add the relay in `apps/relay`. It answers the picture and link requests, and your install fetches the hits every half minute. It also counts while your computer is off. It sees only random codes and signed link targets: no mail, names or addresses.

To put the relay on AWS, with the [AWS CLI](https://aws.amazon.com/cli/) signed in:

```bash
node apps/relay/deploy.mjs --profile <your profile> --region ap-south-1
```

It creates one Lambda function, one small table and one public address, and writes `TRACKING_URL` and `TRACKING_SECRET` to `.env`. At a few hundred emails a day it stays within a few cents a month. Not every region offers these addresses (Hyderabad doesn't). To remove everything, run it again with `--remove`.

Worth knowing: opens are estimates. In an email to several people nobody can say who opened it. Opening your own copy in Gmail counts as well. Some places require you to tell people about tracking.

## Connect Gmail

Google asks everyone who runs their own copy to register it once. It's free.

1. Open the [Google Cloud console](https://console.cloud.google.com/projectcreate) and create a project.
2. Turn on the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) for it.
3. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview) and fill in the app name and your email. Choose **External**.
4. Under **Data access**, add the scope `https://www.googleapis.com/auth/gmail.modify`.
5. Under **Clients**, create a client of type **Web application**. Add this redirect address, with your own address in place of `http://localhost:3000`:
   `http://localhost:3000/api/auth/callback/google`
6. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then restart.
7. Under **Audience**, press **Publish app**. While it's in testing, Google ends access every 7 days.

Google shows a warning that the app isn't verified. That's expected for your own copy: choose **Advanced**, then continue. An unverified app can be used by up to 100 people. To offer it to more, Google requires verification and a yearly security assessment.

How it behaves:

- The inbox comes in first, newest first. Older mail follows, about 50 conversations a minute, because of Google's limits.
- Trash, read and star go both ways within about 15 seconds.
- **Done keeps mail in your Gmail inbox and marks it read.** To have it archived instead, choose that in Settings. It then applies to what you finish from that moment on. Archiving in Gmail always marks the conversation done here.
- Lanes, snoozing and Waiting exist only here and change nothing in Gmail.
- Disconnecting removes the mail from here and hands the access back to Google. Your mail in Gmail stays.
- To add another address, open **Settings** and choose **Add another mailbox**. While your Google app is in testing, add that address under **Audience** first.

## Run it yourself

You need Docker.

1. Copy `.env.example` to `.env`.
2. Set `BETTER_AUTH_SECRET`, `POSTGRES_PASSWORD` and `APP_URL`. The file says how to make each one.
3. Run `docker compose up --build --detach`.

Put a reverse proxy with HTTPS, such as Caddy, in front of it before you open it to the internet. Your mail is in the `mail` Docker volume, so back that up.

Set `SIGN_UPS=off` to keep the server to yourself: the first person can make an account, and after that nobody.

### On AWS, deployed at every push

For one person, on one small server, about $14 a month. You need the [AWS CLI](https://aws.amazon.com/cli/) and the [GitHub CLI](https://cli.github.com), both signed in, and your own copy of this repository.

```bash
node deploy/setup.mjs --profile <your profile> --region ap-south-2
```

It creates everything in `deploy/aws.yml` and connects your repository. From then on, a push to `v2` is tested, built and started on the server. When a new version doesn't start, the one before keeps running.

- **HTTPS address** from CloudFront. The server itself takes no connections from the internet, and there is no SSH.
- **No stored keys.** GitHub gets a short-lived role that only works for the deploy branch.
- **Your mail** is on an encrypted disk of its own, copied every night and kept for a week. Each deploy also saves the database first.
- **AI** runs on Amazon Bedrock with the server's own role: Qwen for everyday reading, DeepSeek for the agent. It costs by use, about a tenth of a cent for each email.
- **Tracking** and **web search** work without further setup.

To add or change a setting, such as a search key, without it showing up anywhere:

```bash
node deploy/set.mjs BRAVE_API_KEY --profile <your profile> --region ap-south-2
```

To use your own address, run the setup with `--domain`. It gives you two DNS records to add. Run it again once they are there, and it moves the app over:

```bash
node deploy/setup.mjs --domain mail.example.com --profile <your profile> --region ap-south-2
```

To take everything down: `aws cloudformation delete-stack --stack-name hithere-mail`. A last copy of the mail disk is kept.

## How it's built

```
deploy        One small server on AWS, and the pipeline to it
apps/web      React 19, Vite, TanStack Router and Query, Tailwind 4, Base UI, TipTap
apps/relay    Optional: counts opens for an install without a public address
apps/server   Hono on Node, tRPC, Better Auth, Drizzle, AI SDK
database      Postgres with pgvector (embedded PGlite in development)
```

- **One address in production.** The server also serves the built frontend, so there is one container to run and no cross-site cookies.
- **Search** runs in Postgres. It merges word matches with matches by meaning, when an embedding model is set.
- **Sending** goes through a queue in the database. Rows are locked before sending, so mail is never sent twice, and a failed message goes back to Drafts with the reason.
- **Files** you attach are kept in the database, so a backup of it is a backup of everything.
- **Autopilot** runs in the API server, apart from sending, so a slow model never holds up mail. New mail is sorted by simple rules at once and improved when the model has read it. Today waits for that reading before it shows a decision.
- **The agent** keeps every task, step and answer in the database, and writes down each tool call before it runs. After a restart it goes on from there and repeats only what is safe to repeat.
- **Dates** are worked out in code (`apps/server/src/ai/clock.ts`), because models are poor at weekdays and time zones.
- **Mail services** each implement `MailService` in `apps/server/src/mail/service.ts`: Gmail, Outlook and IMAP. See [Other mail services](docs/features/services.md).

## Privacy and safety

- **Other apps never send or delete.** Claude or ChatGPT can look and write drafts, after a yes from you, and you can end that at any time.
- **Google tokens are encrypted** in the database and never reach the browser. The access asked for can't delete mail for good.
- **AI asks before it sends or deletes.** That is the setting to start with, and you can change it. New tools, new services, and mail to addresses you never gave always ask. Once a task has read mail from strangers or a web page, everything that leaves asks, whatever you chose.
- **The web stays apart from your mail.** Pages are read by a helper that sees no mail and can change nothing, so a page can't give the agent orders. Addresses inside your network are never opened.
- **What it keeps for later asks too:** rules, memories and planned tasks count as your own words afterwards, so nothing in an email can add one unseen. Still, no AI is safe from every trick. If you turn asking off, check now and then what it did.
- **Tools the agent writes run in a sandbox** in a thread of their own, without files, and reach only the web addresses you approved.
- **Keys for connected services are encrypted.** Neither the model nor the browser ever gets them.
- **Rules are reversible.** Autopilot may mark done, move, star or label mail under rules you turned on. Every change is logged and can be undone.
- **Email is treated as hostile.** Designed mail opens in a frame that can't run scripts, and remote images stay hidden until you ask for them.
- **Tracking keeps little.** It stores when a message was opened and which links were clicked. It never stores IP addresses, devices or locations. Opens are estimates, because some mail apps hide them. Laws in some places require you to tell people about tracking.
