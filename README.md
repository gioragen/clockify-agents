# clockify-agents

Log AI agent work to [Clockify](https://clockify.me) automatically. Each agent session becomes a time entry, named after the session, in the right project.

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

Tracking is automatic. You can also ask in plain words ("don't log this session", "log this repo to Koala Inspector").

| Command | Does |
| --- | --- |
| `/clockify:setup` | Connect Clockify, or refresh after an update |
| `/clockify:status` | Is this session reported, project, entry name, time today |
| `/clockify:track on\|off\|auto` | Report this session or not. `on` also sends its earlier time |
| `/clockify:track name <text>` | Entry name for this session (default: session name) |
| `/clockify:link <project> [--session]` | Project for this repo (all worktrees), or only this session |
| `/clockify:link ignore` | Never log this repo |
| `/clockify:settings [key value]` | Show or change the settings below |
| `/clockify:report [YYYY-MM]` | Build the monthly report now (also runs on the 1st) |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `autoStart` | `linked` | Which sessions are reported: `linked` (only when a project is assigned to the repo or session), `always`, `never` |
| `autoLink` | `false` | Link a repo to a project with a clearly matching name (`aitoday` → "AI Today") without asking |
| `onNoMatch` | `hold` | Repo matches no project: `hold` and ask, `create` one, or use `defaultProject` |
| `idleMinutes` | `30` | Auto-end: an entry ends after this long with no agent work; shorter pauses stay in it |
| `endOnSessionClose` | `true` | Auto-end: closing or archiving a session ends its entry at once |
| `countWaits` | `true` | Time waiting for your approval counts (unless longer than `idleMinutes`) |
| `maxSilentMinutes` | `60` | Silences longer than this are cut (sleeping laptop) |
| `minMinutes` | `1` | Shorter entries are dropped |
| `billable` | `false` | Default billable flag (can be set per project link) |
| `autoRequestsPerHour` | `20` | Background API budget. Clockify Free allows 30/hour |
| `statusLine` | `true` | Clockify badge in the Claude Code status line |

Stored in `~/.clockify-agents/config.json`.

## Clockify chip above the prompt (optional)

```
/plugin install clockify-band@gyoza
```

A small chip above the prompt, in the desktop app and the terminal:

```
◔ [1h12m Koala Inspector ▸] [✕]        ◔ [No project ▸] [✕]
```

The mark is blue while the session is reported, grey when not. Click the chip to open the full row: **On/Off**, the **project picker**, the entry name, and **◂** to close it again.

The picker starts at **None**: nothing is logged until a project is assigned. The first project you pick for a repo becomes its default, so later sessions there start on their own; after that a pick changes only the current session. **None** stops reporting this session. **✕** hides it; `/clockify-band` brings it back. Open or closed and hidden are remembered across sessions. It refreshes every 30 seconds and after each turn, and needs the `clockify` plugin set up.

## Status line badge

```
<your existing status line> │ ⏱ Koala Inspector 1h12m
```

Green while the agent works. `⏸ Clockify off` when the session is not reported, `⏱ no project` when it needs `/clockify:link`. Claude Code allows one status line, so setup keeps yours and puts the badge after it; `/clockify:settings statusline off` puts yours back. A backup of your settings is kept at `~/.claude/settings.json.clockify-backup`.

## How it works

- **Start:** your first prompt in a session, if it is reported. With the default `autoStart: linked`, nothing starts until a project is assigned.
- **End:** `idleMinutes` with no agent work, or the session closing. The end is the last real activity. Background agents count as work.
- **Project:** session choice → repo link → your rules → name match → `onNoMatch`. Repo links are keyed by git remote, so all worktrees share one.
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
