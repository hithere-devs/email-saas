# Claude, ChatGPT and other apps

Lets other apps look at your mail and write drafts, over the [Model Context Protocol](https://modelcontextprotocol.io). Off until it is turned on under Settings, Agent and AI.

## Connect one

1. Turn it on, and copy the address. It is your own address with `/mcp` at the end.
2. In Claude: Settings, Connectors, add a custom connector, and paste it. ChatGPT and others have something similar.
3. You sign in here, choose what the app may do, and say yes.

For Claude Code:

```bash
claude mcp add --transport http hithere-mail https://mail.example.com/mcp
```

## What an app can do

| You allow             | Tools                                                                   |
| --------------------- | ----------------------------------------------------------------------- |
| Look                  | `search_mail`, `list_mail`, `read_mail`, `list_promises`                |
| Look and write drafts | also `write_draft`                                                      |
| Also file mail        | also `file_mail`: done, star, read, label. All of it can be undone here |

- **No app can send or delete.** Drafts wait here for you.
- Both have to allow it: what you chose for the app, and the setting for all apps. You can also choose which mailboxes apps can see.
- **Disconnect** ends the access at once. The page also shows what each app did.

## How it works

Apps sign in with OAuth 2.1, by a client metadata document or by registering. Better Auth does this part. While nobody on the server has it on, the address and the sign-in for apps answer with "not found". The server needs an address with https, except on your own computer.
