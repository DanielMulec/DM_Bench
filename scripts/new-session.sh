#!/bin/bash
# Opens a new Herdr tab in this repo with Pi ready for Daniel and prints what the new session shows.
# Model and thinking level come from .pi/settings.json; auto-approve and unrestricted mode come from
# the pi() wrapper in ~/.zshrc. This script adds the tab and the Telegram connection.
# Usage: scripts/new-session.sh <tab label>      (run inside Herdr)
set -euo pipefail
label=${1:?usage: scripts/new-session.sh <tab label>}
workspace=${HERDR_WORKSPACE_ID:?run this inside a Herdr pane}
repo=$(cd "$(dirname "$0")/.." && pwd)

pane=$(herdr tab create --workspace "$workspace" --cwd "$repo" --label "$label" --no-focus |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["result"]["root_pane"]["pane_id"])')
# A new pane needs a moment to reach its shell prompt, and Herdr refuses to start an agent before that.
started=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if herdr agent start "$label" --kind pi --pane "$pane" --timeout 90000 >/dev/null 2>&1; then started=yes; break; fi
  sleep 2
done
[ -n "$started" ] || { echo "Pi did not start in pane $pane; the tab \"$label\" is left open for a look" >&2; exit 1; }

herdr pane send-text "$pane" "/telegram-connect --name $label" >/dev/null
sleep 1
herdr pane send-keys "$pane" enter >/dev/null
sleep 6

echo "pane $pane, tab \"$label\". The new session shows:"
herdr pane read "$pane" --source visible | grep -v '^[[:space:]]*$' | tail -8 | cut -c1-200
