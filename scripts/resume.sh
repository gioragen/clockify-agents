#!/bin/sh
# Runs after every tool call, so it must be cheap: Node only starts if some session is waiting on you.
dir=${CLOCKIFY_AGENTS_HOME:-$HOME/.clockify-agents}/waiting
for f in "$dir"/*; do
  [ -e "$f" ] && exec /bin/sh "$(dirname "$0")/run.sh" hook Resume
  break
done
exit 0
