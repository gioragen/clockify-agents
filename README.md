# clockify-agents

Log AI agent work to [Clockify](https://clockify.me) automatically. Each agent session becomes a time entry, named after the session, in the right project.

- **MCP server** (any MCP client): status, projects, entries, settings, monthly report.
- **Claude Code plugin**: hooks that start and end entries on their own, plus slash commands.

Node 20+, no dependencies. macOS, Linux.

## Install

```sh
git clone https://github.com/gioragen/clockify-agents ~/repos/clockify-agents
sh ~/repos/clockify-agents/cli/run.sh setup
```

Setup asks for a Clockify API key (Clockify → Preferences → Advanced → Manage API keys) and stores it in the macOS Keychain (`~/.clockify-agents/api-key` on Linux). It then schedules an hourly sync and installs the Claude Code plugin. Restart open Claude Code sessions afterwards.

Keep the folder outside Downloads, Desktop and Documents: macOS blocks background jobs there. If you move or update it, run `setup` again (no questions the second time; `--reconfigure` asks again).

## Use in Claude Code

Tracking is automatic. You can also ask in plain words ("don't log this session", "log this repo to Koala Inspector").

| Command | Does |
| --- | --- |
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
| `autoStart` | `linked` | Which sessions are reported: `linked` (repo has a project), `always`, `never` |
| `autoLink` | `true` | Link a repo to a project with a clearly matching name (`aitoday` → "AI Today") |
| `onNoMatch` | `hold` | Repo matches no project: `hold` and ask, `create` one, or use `defaultProject` |
| `idleMinutes` | `30` | Auto-end: an entry ends after this long with no agent work; shorter pauses stay in it |
| `endOnSessionClose` | `true` | Auto-end: closing or archiving a session ends its entry at once |
| `countWaits` | `true` | Time waiting for your approval counts (unless longer than `idleMinutes`) |
| `maxSilentMinutes` | `60` | Silences longer than this are cut (sleeping laptop) |
| `minMinutes` | `1` | Shorter entries are dropped |
| `billable` | `false` | Default billable flag (can be set per project link) |
| `autoRequestsPerHour` | `20` | Background API budget. Clockify Free allows 30/hour |

Stored in `~/.clockify-agents/config.json`.

## How it works

- **Start:** your first prompt in a session, if it is reported.
- **End:** `idleMinutes` with no agent work, or the session closing. The end is the last real activity. Background agents count as work.
- **Project:** session choice → repo link → your rules → name match → `onNoMatch`. Repo links are keyed by git remote, so all worktrees share one.
- **Name:** the session name. Renaming the session renames the entry, unless you edited it in Clockify.
- **Sync:** finished entries are sent in the background, tagged `claude-code`. Clockify allows one running timer, so entries are never left running, and a timer you started yourself is never touched.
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
cli/                   run.sh + main.mjs: setup | doctor | sync | report | mcp | uninstall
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
