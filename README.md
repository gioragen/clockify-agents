# Clockify for agents

A Claude Code plugin that logs agent work to Clockify, picks the project for each repo, and writes a report on the 1st of every month. Needs Node 20+ and has no dependencies.

## Set up

    sh scripts/run.sh setup

Keep this folder outside Downloads, Desktop and Documents, since macOS blocks background jobs from reading those. The plugin and the hourly job both run from here, so if you move the folder, run setup again.

The API key is stored in your macOS Keychain. It is only ever sent to `*.clockify.me`.

## Use

In Claude Code, ask in plain words ("log this repo to Koala Inspector", "rename the last entry", "move this month too") or use:

| Command | Does |
| --- | --- |
| `/clockify:status` | Current project, time today, anything stuck |
| `/clockify:link [project]` | Choose the project for this repo, or `ignore` it |
| `/clockify:report [YYYY-MM]` | Build a report now |

In a terminal: `sh scripts/run.sh doctor | sync | report [YYYY-MM] | uninstall`.

## How the project is chosen

1. A choice made for this session only
2. The saved link for the repo. All worktrees share it, because it is keyed by git remote
3. Your rules, such as `github.com/acme/*` to a client project
4. A confident name match (`aitoday` = "AI Today", `koala-inspector-dev` = "Koala Inspector")
5. A similar but uncertain name: the time is held and you are asked
6. No match: create a project, hold the time, or use a default (`onNoMatch`)

## What counts as time

- From your prompt until Claude stops, including background subagents. Pauses up to 5 minutes stay in the same entry.
- Time spent waiting for you to approve or answer something is left out when the wait is longer than that pause.
- Silences over 60 minutes are cut, so a sleeping laptop is not logged. A single command that runs silently for longer is cut too; raise `maxSilentMinutes` if you have those.
- Blocks under a minute are not logged.
- Entries are added as finished entries, so a timer you started yourself is never stopped.
- Parallel agents overlap. Reports show agent time (the sum) and elapsed time (overlaps counted once).
- Everything is non-billable unless you say otherwise.

Entry descriptions start with the repo name, followed by your commit subjects, or the session title, or the branch. Prompts and code are never sent.

## Limits

Clockify's Free plan allows 30 API requests an hour per workspace. Background sync stops at 20 and queues the rest. On a paid plan, raise `autoRequestsPerHour`.

## Files

`~/.clockify-agents/` holds settings (`config.json`), the local history and `log.txt`. Reports go to `~/clockify-reports/`.

Run the tests with `npm test`.
