#!/bin/sh
# Finds Node even when the caller (launchd, a GUI app) has a bare PATH, then runs the CLI.
here=$(cd "$(dirname "$0")/.." && pwd)
home_dir=${CLOCKIFY_AGENTS_HOME:-$HOME/.clockify-agents}
node=$(command -v node 2>/dev/null)
[ -x "$node" ] || { [ -f "$home_dir/node-path" ] && node=$(cat "$home_dir/node-path"); }
if [ ! -x "$node" ]; then
  for n in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME"/.nvm/versions/node/*/bin/node \
           "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node "$HOME/.local/share/mise/shims/node" "$HOME/.asdf/shims/node"; do
    [ -x "$n" ] && node=$n
  done
fi
if [ ! -x "$node" ]; then
  echo "clockify-agents: Node.js 20+ not found" >&2
  [ "$1" = hook ] && exit 0
  exit 1
fi
exec "$node" "$here/cli/main.mjs" "$@"
