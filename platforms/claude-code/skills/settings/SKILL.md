---
description: Show or change Clockify auto-start, auto-end and auto-link settings
argument-hint: "[setting value ...]"
disable-model-invocation: true
---
Show or change Clockify settings. Request: "$ARGUMENTS"

- Empty → call the clockify `configure` tool with no arguments and show these as a short table: autoStart, autoLink, onNoMatch, idleMinutes, countWaits, endOnSessionClose, maxSilentMinutes, minMinutes, billable, statusLine.
- Otherwise map the request to `configure` with `set`, for example:
  - `autostart linked|always|never` → `autoStart`
  - `autolink on|off` → `autoLink`
  - `idle 30` → `idleMinutes`
  - `waits on|off` → `countWaits`
  - `end-on-close on|off` → `endOnSessionClose`
  - `nomatch hold|create|default <project>` → `onNoMatch` (+ `defaultProject`)
  - `statusline on|off` → `statusLine` (adds or removes the badge in the Claude Code status line; say it shows after the next message)
- Confirm the new values in one line each.
