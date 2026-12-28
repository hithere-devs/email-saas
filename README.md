# Hithere Mail

Open source email that shows what each message wants from you.

Most inboxes list subject lines. Hithere Mail leads with the request ("Approve the $10,500 budget"), its deadline, and a reply that's ready to edit. Mail is sorted into four lanes: **Reply**, **Waiting**, **Read** and **Rest**.

> **Early development.** You can use everything below with a sample mailbox. Connecting Gmail and Outlook is not built yet, so it can't replace your mail app today.

## What works

- Four lanes, plus snooze, star, done, trash and undo
- Replies and new messages, saved as you type, with ten seconds to take back a send
- Search across all mail, with filters like `from:maya has:attachment after:2026-12-01`
- Open and link tracking, off unless you turn it on for a message
- Drafts, sorting and answers from any AI model, including one on your own computer
- Keyboard control for everything (press `?`), a phone layout, light and dark themes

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
| `pnpm db:generate`            | Creates a migration after you change `schema.ts`        |

## Run it yourself

You need Docker.

1. Copy `.env.example` to `.env`.
2. Set `BETTER_AUTH_SECRET`, `POSTGRES_PASSWORD` and `APP_URL`. The file says how to make each one.
3. Run `docker compose up --build --detach`.

Put a reverse proxy with HTTPS, such as Caddy, in front of it before you open it to the internet. Your mail is in the `mail` Docker volume, so back that up.

## How it's built

```
apps/web      React 19, Vite, TanStack Router and Query, Tailwind 4, Base UI, TipTap
apps/server   Hono on Node, tRPC, Better Auth, Drizzle, AI SDK
database      Postgres with pgvector (embedded PGlite in development)
```

- **One address in production.** The server also serves the built frontend, so there is one container to run and no cross-site cookies.
- **Search** runs in Postgres. It merges word matches with matches by meaning, when an embedding model is set.
- **Sending** goes through a queue in the database. Rows are locked before sending, so mail is never sent twice, and a failed message goes back to Drafts with the reason.
- **Mail services** each implement `MailProvider` in `apps/server/src/mail/providers.ts`.

## Privacy and safety

- **AI can't act.** It has no tools. It can write text, but it can't send, delete or forward mail.
- **Email is treated as hostile.** Designed mail opens in a frame that can't run scripts, and remote images stay hidden until you ask for them.
- **Tracking keeps little.** It stores how often and when a message was opened and which links were clicked. It never stores IP addresses, devices or locations. Opens are estimates, because some mail apps hide them. Laws in some places require you to tell people about tracking.
