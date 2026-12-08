---
description: Start, stop or cancel Clockify reporting for this session, or rename its entry
argument-hint: "[start | stop | cancel | auto | name <text>]"
disable-model-invocation: true
---
Change Clockify reporting for this session. Request: "$ARGUMENTS"

Call the clockify `track` tool:
- `start` (or `on`) → `enabled: true`. `stop` (or `off`) → `enabled: false`. Both apply from now on. `auto` → `reset: true` (follow autoStart again).
- `cancel` → `cancel: true`: the entry being recorded is dropped (never sent to Clockify) and the session stops.
- `name <text>` → `name: "<text>"`. `name` with no text → `name: ""` (back to the session name).
- Empty → no arguments, just show the state.

Starting needs a project: if the tool says there is none, suggest /clockify:link. Then tell me in one or two lines: started, stopped or cancelled and why, the project, and the entry name.
