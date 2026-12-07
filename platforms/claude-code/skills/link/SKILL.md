---
description: Choose the Clockify project for this repo, or only this session
argument-hint: "[project name] [--session]"
disable-model-invocation: true
---
Choose the Clockify project. Request: "$ARGUMENTS"

- `--session` in the request → `scope: "session"` (only this session). Otherwise `scope: "repo"` (this repo and all its worktrees). Linking a repo happens only this way.
- If a project is named, call the clockify `choose_project` tool with it.
- If no project is named, call `status` and `list_projects`, then ask me to pick with AskUserQuestion, suggestions first. Offer a new project named after the repo as one option.
- Set `create` only if I ask for a new project, and `billable` only if I say so.

Then say in one line where this session's time goes. It starts reporting now (from its start), unless it was stopped by hand.
