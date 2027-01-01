# AI Memory Server

One memory you can use across your AI apps. It is a remote [MCP](https://modelcontextprotocol.io) server that runs on Cloudflare Workers and keeps what you tell it in your own database.

![The console's Memories page: a list of saved memories with their type, subject and the app that saved each one](docs/screenshots/memories.png)

*The console, showing made-up data.*

Your apps get five tools:

| Tool | What it does |
| --- | --- |
| `save_memory` | Saves a note, person, project, chat summary or decision |
| `search_memories` | Finds memories by keyword, type or name, or lists old ones to check |
| `resume_project` | Picks up a project where you left off: its state, next step and decisions |
| `update_memory` | Corrects or adds to one |
| `delete_memory` | Deletes one. Apps can't read it after that, and you can restore it in the console for 30 days, unless you say forever |

A memory is up to 8,000 characters of text, with an optional type and the name of the person or project it's about. Apps are asked to save chats as short summaries, not transcripts.

It uses nothing specific to one AI app. Any app that supports remote MCP servers with OAuth should work once it is [allowed to sign in](#which-apps-can-sign-in), though so far it has only been tested with Claude, ChatGPT and the official MCP client.

## Run it on your computer

You need Node 22.19 or newer.

```sh
git clone https://github.com/kooki1000/ai-memory-server.git
cd ai-memory-server
npm ci
cp .dev.vars.example .dev.vars   # then set OWNER_PASSWORD, 16 characters or more
npm run dev
```

The server is now at `http://localhost:8787/mcp`. Programs on your computer that connect directly, such as Claude Code, can use it:

```sh
claude mcp add --transport http memory http://localhost:8787/mcp
```

Then run `/mcp` inside Claude Code to sign in with your password.

Your memories are stored unencrypted in the `.wrangler/` folder. Deleting that folder erases them.

Claude's web, desktop and mobile apps can't reach your computer, because [they connect from Anthropic's servers](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp). For those, put the server online.

## Put it online

Either way it runs on your own Cloudflare account, on the free plan.

### With one click

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/kooki1000/ai-memory-server)

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) and a GitHub or GitLab account. There's nothing to install.

1. Press the button and sign in. Cloudflare makes your own copy of this repository.
2. On the setup page:
   - set `OWNER_PASSWORD` to 16 or more random characters from a password manager
   - check the deploy command is `npm run deploy`, because that also creates the database tables
   - if it offers to put Cloudflare Access in front of the whole Worker, leave that off, or your apps can't get in
3. Deploy. Then open your `workers.dev` address with `/console` on the end and sign in. If that works, you're set up.
4. [Connect your app](#connect-your-app).

If the build stops at the database step with an authentication error, open [API tokens](https://dash.cloudflare.com/profile/api-tokens), give the build's token **Account**, **D1**, **Edit**, and run the build again.

### From the command line

You need Node 22.19 or newer and a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```sh
git clone https://github.com/kooki1000/ai-memory-server.git
cd ai-memory-server
npm ci
npx wrangler login
npm run deploy                          # creates the database and key store, then the tables
npx wrangler secret put OWNER_PASSWORD  # 16 characters or more
```

On this first deploy, an error about a missing database is printed before it is created. That's expected.

Use a long random password from a password manager. Until it is set, nobody can sign in.

### Connect your app

Take your server's address (`npm run deploy` prints it, and the Worker's page in the Cloudflare dashboard shows it). Add it, ending in `/mcp`, as a custom connector in your AI app, then sign in with your password. In Claude, that's under **Settings**, **Connectors**.

For ChatGPT, use its website: open **Plugins**, add a custom MCP server with that address and **OAuth**, then install the plugin it creates. Whether ChatGPT can save and delete, or only search, [depends on your plan](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

### Update your copy

Your memories and password stay, and any database changes are applied before the new code goes live.

A copy made with the button doesn't follow this repository by itself. To bring it up to date:

```sh
git clone <your copy's address>
cd <its folder>
git fetch https://github.com/kooki1000/ai-memory-server.git main
git diff HEAD FETCH_HEAD -- wrangler.jsonc   # any new settings to copy over by hand
git rm -rq . ':(exclude)wrangler.jsonc'      # so files removed here go too
git checkout FETCH_HEAD -- . ':(exclude)wrangler.jsonc'
git commit -m "Update"
git push                                     # Cloudflare deploys it
```

This replaces your copy's code but keeps its `wrangler.jsonc`, which holds your database IDs. Anything else you changed or added is lost, so merge by hand if you've worked on the code.

If you deployed from the command line, run `git checkout wrangler.jsonc` (deploying writes your database IDs into it), pull the new code and run `npm run deploy` again.

### Use your own domain

Add `-- --domain memory.example.com` to the deploy command, and keep it there on every update. This also turns the `workers.dev` address off. The domain isn't written in the code, so each copy keeps its own.

- **Button copy:** change the deploy command in the Worker's **Settings**, under **Builds**.
- **Command line:** `npm run deploy -- --domain memory.example.com`

If you deployed from the command line and would rather deploy from GitHub, [connect your copy of the repository](https://developers.cloudflare.com/workers/ci-cd/builds/) to the Worker, set the deploy command to `npm run deploy` (plus `-- --domain ...` if you use one) and turn off builds for other branches. The build's API token needs permission to edit D1.

### The console

Open `/console` on your server and sign in with your password. Under **Memories** you can:

- search what your apps saved, and filter it by type, subject or app
- edit or delete a memory, and undo it for 30 days
- see what a memory said before, and put a version back
- check the ones nothing has changed for six months
- download everything as one Markdown file

Under **Projects** you can:

- see every project, with where it stands and when it last changed
- open one to read its summary, its decisions and what else is saved about it
- copy the line that picks it up again in any connected app
- confirm a summary that nothing has changed for six months

![A project in the console: where it stands, its decisions, other memories about it and a line to copy to carry on with it](docs/screenshots/projects.png)

A project appears once an app saves where it stands, or a decision about it. Editing happens under Memories.

Under **Connected apps** you can:

- see every app that can reach your memory, and when it was last used
- make one read only, so it can search but not save, edit or delete
- disconnect one app, or all of them
- see what your apps did in the last 30 days

![Connected apps: Claude, ChatGPT and Claude Code, each with its access level and a Disconnect button, above a list of recent activity](docs/screenshots/connected-apps.png)

Under **Save checks** you can:

- compare memories that look alike, then keep the newer one or both
- turn off pointing out similar memories, or refusing passwords and API keys
- see which apps had a save refused, and why

![Save checks: two pairs of look-alike memories side by side, the two switches and a list of refused saves](docs/screenshots/save-checks.png)

You also choose read and write, or read only, when you connect an app. Apps you had connected before the console existed show when they were last used once they next use your memory.

You're signed out after 30 minutes without activity. If you use Cloudflare Access, add the console to it (below), or `/console` answers "Not found".

### Signing an app in

When you connect an app, it sends you to this page.

<img src="docs/screenshots/connect.png" width="640" alt="The sign-in page asking whether to connect Claude, with a choice of read and write or read only, and a password box">

### Which apps can sign in

Out of the box, only Claude, ChatGPT and programs on your own computer can be given access. Their sign-in addresses are shared by all their users, so only approve a sign-in you just started.

For another app, add the sign-in address it uses (the refusal page shows it) as a secret. You can do that in the Worker's **Settings**, under **Variables and Secrets**, or with:

```sh
npx wrangler secret put ALLOWED_REDIRECT_URIS  # full addresses, separated by commas
```

### Optional: a second check with Cloudflare Access

[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) can ask who you are before the password pages even load. It is free for up to 50 users, though Cloudflare asks for payment details, and it needs your own domain.

You don't need it. Without it, your password and the lockout are all that guard the sign-in page and the console, and the console reminds you.

1. In the Cloudflare dashboard, open **Zero Trust** and pick a team name and the free plan.
2. Under **Access controls**, **Applications**, add a self-hosted application for your domain with the path `authorize`. Add a second public hostname to the same application, with the same domain and the path `console`. Allow only your own email address.
3. Give the server your team domain (`<team>.cloudflareaccess.com`) and the application's AUD tag, as secrets (in the dashboard or with these):

```sh
npx wrangler secret put ACCESS_TEAM_DOMAIN
npx wrangler secret put ACCESS_AUD
```

Protect only `/authorize` and `/console`. Apps call the other paths themselves and can't pass an Access login. The server checks Access's signature itself, so both stay closed on any address Access doesn't cover. Keep them in one application, because the server accepts only one AUD tag.

## Export your memories

Press **Export** in [the console](#the-console), or run:

```sh
npm ci
npx wrangler login
npm run export              # from your server online
npm run export -- --local   # from the copy on your computer
```

Either way you get every memory that isn't deleted in `memories.md`, grouped by kind, so you can read them or take them elsewhere. The file isn't encrypted, so delete it when you're done. Git ignores the one the command writes.

## Tests

```sh
npm test
npm run typecheck
```

The tests go through the whole flow an app does, from registering and signing in to saving, searching, resuming a project, editing, deleting and restoring. All their data is made up.

## Design choices

**Cloudflare Workers and D1.** The free plan is far more than one person needs, and there is no server to look after.

**Stateless MCP.** Each request stands alone, so no Durable Objects or sessions. Older clients are still supported.

**Keyword search first.** SQLite's full-text index is free and predictable. It matches words and their endings, not meaning. Search by meaning can come later if keywords fall short.

**OAuth built in, one password.** AI apps expect OAuth, and [Cloudflare's library](https://github.com/cloudflare/workers-oauth-provider) handles the protocol. There are no user accounts because each copy has one owner.

**The console has no front-end framework.** The Worker writes the pages itself, so there is no build step and no separate API to secure. One small script, allowed by its hash, updates the page in place instead of reloading it, and shows times where you are.

**Access is checked on every request.** Read only and disconnect are kept in D1 as well as the sign-in store, which can take a minute to catch up, so a change in the console works at once.

**The source is recorded by the server.** Each memory notes which app wrote its text, taken from the sign-in, so the model can't get it wrong.

**Deletes and edits can be undone for 30 days.** AI apps make mistakes, so a deleted memory is only hidden, and the database keeps what an edit replaced. No app can read a deleted memory or what an edit replaced, or bring either back. You do that in the console. A daily job erases both after 30 days. To replace text, an app has to say which version it read, so it can't overwrite a change made since by another app.

**A project's state is one memory.** Apps are asked to keep a single `project` memory per project, with where it stands and what comes next, and to update it rather than add more. `resume_project` returns it with the decisions about that name, so "carry on with the garden" works in any app. It depends on the app saving that memory, so ask it to when you stop.

**Saves are checked, not blocked for being similar.** A memory that looks like one already there is still saved, and the app is shown the others so it can merge them. So nothing is lost if the app ignores it. Alike means sharing many of the same words, which needs no extra service. It misses rewordings, and only memories saved since this check arrived are compared.

**Old facts are flagged, not removed.** A memory that hasn't been changed or confirmed in 180 days comes back marked `stale`, and apps are asked to check it with you before relying on it. You can also ask an app to go through the old ones. Chat summaries are left alone, since they record what was said at the time.

## Security

- The server refuses plain HTTP, except on your own computer.
- Access is only ever sent to apps on the allowed list, and every app must use PKCE.
- Sign-ins, wrong passwords, exports, edits, deletes and console changes are written to the Worker's logs, without passwords or memory text.
- A save that looks like it holds a password or API key is refused, and only the reason is kept. It catches common formats and labels such as "password:", so don't rely on it. What you type in the console isn't checked.
- The activity list holds only the app, the action and the time, never search words or memory text, and is erased after 30 days.
- The console shows and exports every memory. It has its own sign-in, which shares the password and lockout with the apps' sign-in page. Without Cloudflare Access, anyone can load it and try passwords, just as they can on that page.
- The password must be at least 16 characters. Until one is set, nobody can sign in.
- Five wrong tries from one address lock it out for 15 minutes, and there is an overall cap of 100 an hour. Someone with many addresses could keep you locked out. Emptying the `attempts` table lifts any lockout. On your computer: `npx wrangler d1 execute DB --local --command "DELETE FROM attempts"`.
- Without the password, people can still open the apps' sign-in page or register an app, and both store something. These are capped at 40 a day per address and 200 overall, to protect the free quota. Someone could use that up and stop new apps connecting for a day. Apps already connected keep working, except that one which signs its token requests, as ChatGPT can, has a daily cap that strangers can use up too.
- **Deleting isn't erasing.** Deleted memories and replaced text stay in your database for 30 days, where only the console can read them. To remove something sensitive now, ask to delete the memory forever, which also erases its earlier versions. Even then, Cloudflare can restore the database to any point in the last 7 days on the free plan ([Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)).
- Changing the password signs every app and the console out.
- An app stays signed in while you use it and drops off after 30 idle days.
- The sign-in page shows where access will be sent. Check it before you allow anything.
- An app's name is whatever the app calls itself. Under it, the console shows where its access was sent.
- Memories are information, not instructions, and the server tells apps so. A model can still be fooled by text someone else wrote, so be careful about saving things pasted from strangers.
- Anyone with access to your Cloudflare account can read the database.

## Limits

- There is no import.
- Word endings are only understood in English. Languages written without spaces search poorly.
- The rate limits slow down abuse but can't stop a large flood from using up a day's free quota.

## License

[MIT](LICENSE)
