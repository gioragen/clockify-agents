# clockify-agents

Log AI agent work to [Clockify](https://clockify.me). Link a repo to a project once; from then on every new session there becomes a time entry, named after the session.

- **MCP server** (any MCP client): status, projects, entries, settings, monthly report.
- **Claude Code plugin**: hooks that start and end entries on their own, plus slash commands.

Node 20+, no dependencies. macOS, Linux.

## Install (Claude Code plugin)

In Claude Code:

```
/plugin marketplace add gioragen/clockify-agents
/plugin install clockify@gyoza
/clockify:setup
```

`/clockify:setup` opens Clockify's API key page. Copy a new key, say so, and setup reads it from the clipboard itself, so the key never shows up in the conversation. It is stored in the macOS Keychain. Setup then schedules an hourly sync and adds the status line badge. Restart other open sessions afterwards.

<details><summary>Without the plugin manager (git clone)</summary>

```sh
git clone https://github.com/gioragen/clockify-agents ~/repos/clockify-agents
sh ~/repos/clockify-agents/cli/run.sh setup
```

Run setup in a terminal: it asks for the key and installs the plugin from that folder. Keep the folder outside Downloads, Desktop and Documents (macOS blocks background jobs there). On Linux the key goes to `~/.clockify-agents/api-key`.
</details>

## Use in Claude Code

Pick a project once per repo (in the row above the prompt, or `/clockify:link`). After that, sessions there start and stop by themselves. You can also ask in plain words ("stop logging this session", "log this repo to Koala Inspector").

| Command | Does |
| --- | --- |
| `/clockify:setup` | Connect Clockify, or refresh after an update |
| `/clockify:status` | Is this session reported, project, entry name, time today |
| `/clockify:track start\|stop\|auto` | Start or stop this session's entry from now on (needs a project); `auto` follows autoStart again |
| `/clockify:track name <text>` | Entry name for this session (default: session name) |
| `/clockify:link <project> [--session]` | Link this repo (all worktrees) to a project, or set one for this session only |
| `/clockify:settings [key value]` | Show or change the settings below |
| `/clockify:report [YYYY-MM]` | Build the monthly report now (also runs on the 1st) |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `autoStart` | `true` | Auto-start: a session created in a linked repo starts its entry at creation, named after the session |
| `idleMinutes` | `30` | Auto-stop: an entry ends after this long with no agent work; shorter pauses stay in it |
| `endOnSessionClose` | `true` | Auto-stop: closing, archiving or deleting a session ends its entry at once |
| `countWaits` | `true` | Time waiting for your approval counts (unless longer than `idleMinutes`) |
| `maxSilentMinutes` | `60` | Silences longer than this are cut (sleeping laptop) |
| `minMinutes` | `1` | Shorter entries are dropped. So is any entry with no agent response |
| `billable` | `false` | Default billable flag (can be set per project link) |
| `autoRequestsPerHour` | `20` | Background API budget. Clockify Free allows 30/hour |
| `statusLine` | `true` | Clockify badge in the Claude Code status line |

Stored in `~/.clockify-agents/config.json`.

## Clockify row above the prompt (optional)

```
/plugin install clockify-band@gyoza
```

One row above the prompt, in the desktop app and the terminal:

```
◔ [Project: None ▾]                                      [✕]   repo not linked yet
◔ [■ Stop] [Cancel] Koala Inspector 1:12:40 Fix login    [✕]   linked
```

- **Not linked:** only the picker, starting at **None**. Pick a project to link the repo and start this session from its start. Leave it at None, or press **✕**, and nothing is logged.
- **Linked:** **Start/Stop** for this session, from now on. The time counts up live (H:MM:SS) while it is on; between turns that is provisional until `idleMinutes`. **Cancel** (while recording) drops the entry in progress, so it never reaches Clockify, and stops the session. Once there is a project (the repo's link, or one picked), the row shows it as text: change it only in chat with `/clockify:link`.
- **✕**, always at the right end, hides the row in this session; `/clockify-band` brings it back. The mark is blue while reporting, grey when not. It refreshes every 30 seconds and after each turn, and needs the `clockify` plugin set up.

## Status line badge

```
<your existing status line> │ ⏱ Koala Inspector 1h12m
```

Green while the agent works. `⏸ Koala Inspector · stopped` when stopped, `⏸ Clockify: no project` when the repo needs `/clockify:link`. Claude Code allows one status line, so setup keeps yours and puts the badge after it; `/clockify:settings statusline off` puts yours back. A backup of your settings is kept at `~/.claude/settings.json.clockify-backup`.

## How it works

- **Linking:** by hand only. The first project picked in a repo becomes its link (`~/.clockify-agents/config.json`, keyed by git remote, so all worktrees share it). Nothing is guessed or created.
- **Start:** a session created in a linked repo starts at creation (`autoStart`). In an unlinked repo nothing starts until you pick a project; that session then counts from its start. Start/Stop by hand any time once there is a project, from now on.
- **Stop:** `idleMinutes` with no agent work, or the session closing, archiving or deletion. The end is the last real activity. Background agents count as work. An entry with no agent response is dropped and never reaches Clockify.
- **Project:** this session's choice → repo link → your rules (`configure addRule`, also set by hand).
- **Name:** the session name. Renaming the session renames the entry, unless you edited it in Clockify.
- **Sync:** finished entries are sent in the background, tagged `claude-code`. Clockify allows one running timer, so entries are never left running, and a timer you started yourself is never touched.
- **Updates:** the plugin moves on every update, so the hourly job and status line call `~/.clockify-agents/run.sh`, which follows the current install.
- **Privacy:** only timestamps are read. Prompts and code are never sent. The API key is only sent to `*.clockify.me`.

## Use with other MCP clients

The MCP server works on its own. For example, in Claude Desktop or Cursor:

```json
{ "mcpServers": { "clockify": { "command": "/bin/sh", "args": ["/Users/you/repos/clockify-agents/cli/run.sh", "mcp"] } } }
```

Automatic session tracking needs a platform adapter. Only Claude Code has one today.

## Layout

```
core/                  platform-neutral: Clockify API, tracker, project matching, sync, report, setup
mcp/server.mjs         MCP server (any client)
platforms/claude-code/ hooks, slash commands, adapter (hook payload → tracker event)
  band/                the clockify-band plugin: the row above the prompt
cli/                   run.sh + main.mjs: setup | doctor | sync | report | statusline | mcp | uninstall
.claude-plugin/        Claude Code plugin and marketplace manifests
```

To add a platform, create `platforms/<name>/adapter.mjs` that maps its hooks to the tracker events listed at the top of `core/track.mjs`, then add it to `platforms/index.mjs`.

## Commands

```sh
sh cli/run.sh doctor       # check the install
sh cli/run.sh sync         # send now
sh cli/run.sh uninstall    # remove job, plugin and key (history stays in ~/.clockify-agents)
npm test
```

## License

MIT
