---
description: Connect Clockify (API key, workspace) and turn on the hourly sync and status line badge
argument-hint: "[--reconfigure]"
disable-model-invocation: true
---
Set up Clockify for agents. Request: "$ARGUMENTS"

The API key must never appear in this conversation: never ask me to paste it, never print it, never read the clipboard yourself.

1. Run `sh "${CLAUDE_PLUGIN_ROOT}/cli/run.sh" doctor`. If every line is ok and I did not ask to reconfigure, run `sh "${CLAUDE_PLUGIN_ROOT}/cli/run.sh" setup` (it refreshes paths without questions), show the result, and stop.
2. Otherwise open https://app.clockify.me/user/preferences#advanced for me (`open` on macOS) and tell me: Manage API keys → Generate new → name it "Agents" → Copy. Wait until I say it is copied.
3. Ask me with AskUserQuestion: when a repo matches no Clockify project, hold the time and ask (recommended) or create a project named after the repo.
4. Run `sh "${CLAUDE_PLUGIN_ROOT}/cli/run.sh" setup --clipboard --hold-projects` (or `--create-projects`), adding `--reconfigure` if I asked. The script reads the key from the clipboard itself and clears it.
   - If it lists several workspaces in an error, ask me which, then re-run with `--workspace "<name>"`.
   - On Linux there is no clipboard step: tell me to run `sh "${CLAUDE_PLUGIN_ROOT}/cli/run.sh" setup` in a terminal.
5. Run doctor again and summarize in a few lines. Tell me to restart other open Claude Code sessions.
