---
description: Choose the Clockify project for this repo, or only this session
argument-hint: "[project name | ignore] [--session]"
disable-model-invocation: true
---
Choose the Clockify project. Request: "$ARGUMENTS"

- `--session` in the request → `scope: "session"` (only this session). Otherwise `scope: "repo"` (this repo and all its worktrees).
- If a project is named, call the clockify `choose_project` tool with it. If it says "ignore", pass `ignore: true`.
- If no project is named, call `status` and `list_projects`, then ask me to pick with AskUserQuestion, suggestions first. Offer a new project named after the repo as one option.
- Set `create` only if I ask for a new project, and `billable` only if I say so.
