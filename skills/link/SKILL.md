---
description: Choose the Clockify project for this repo
argument-hint: "[project name | ignore]"
disable-model-invocation: true
---
Choose the Clockify project for this repo. Request: "$ARGUMENTS"

- If a project is named, call the clockify `choose_project` tool with it. If it says "ignore", pass `ignore: true`.
- If the request is empty, call `status` and `list_projects`, then ask me to pick with AskUserQuestion, suggestions first. Offer a new project named after the repo as one option.
- Set `create` only if I ask for a new project, and `billable` only if I say so.
