#!/bin/sh
# The worktree setup hook that .pi/settings.json names for pi-subagents. A worktree it makes
# starts with a link to the main checkout's node_modules, through which `pnpm install` would
# write into that checkout (pi-subagents' docs/configuration.md, "worktreeSetupHook"; #52).
# The hook removes the link and installs the worktree's own packages and Git hooks, with
# pnpm's output on stderr: its stdout is the JSON pi-subagents reads.
set -eu
cat >/dev/null
if [ -L node_modules ]; then
  rm node_modules
fi
pnpm install --prefer-offline --frozen-lockfile >&2
printf '{}\n'
