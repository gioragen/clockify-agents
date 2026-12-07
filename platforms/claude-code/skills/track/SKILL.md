---
description: Turn Clockify reporting on or off for this session, or rename its entry
argument-hint: "[on | off | auto | name <text>]"
disable-model-invocation: true
---
Change Clockify reporting for this session. Request: "$ARGUMENTS"

Call the clockify `track` tool:
- `on` → `enabled: true`. `off` → `enabled: false`. `auto` → `reset: true` (follow the autoStart setting again).
- `name <text>` → `name: "<text>"`. `name` with no text → `name: ""` (back to the session name).
- Empty → no arguments, just show the state.

Then tell me in one or two lines: reporting on or off and why, the project, and the entry name. If reporting is on but there is no project, suggest /clockify:link.
